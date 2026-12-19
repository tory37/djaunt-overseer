import * as fs from "fs";
import { loginCommandLine, startHostHidden, startScriptText } from "../host/src/hiddenStart";
import { HostConnection } from "../host/src/hostConnection";
import { readHostEndpoint } from "../host/src/hostEndpoint";
import { claudeSettingsPath, HostBuild, hostLogPath, startScriptPath } from "../host/src/hostFiles";
import { HostRequest, HostStatus, PairingOffer } from "../host/src/protocol";
import { ensureNewestHost, findNodeTools, hasUnfinishedInstall, removeOtherBuilds, removeUnfinishedInstall } from "./hostInstall";
import { addLoginEntry, removeLoginEntry } from "./hostLoginEntry";
import { SetupOutcome, withSetupLock } from "./hostSetupLock";
import { Environment } from "./loginShell";
import { isProcessAlive } from "./processTable";

const HOST_ANSWER_TIMEOUT_MS = 3_000;
const PAIRING_OFFER_TIMEOUT_MS = 60_000;
const HOST_START_TIMEOUT_MS = 20_000;
const HOST_STOP_TIMEOUT_MS = 20_000;
const POLL_MS = 100;

export interface HostLifecycleOptions {
  directory: string;
  shippedDir: string;
  loginEntryName: string;
  environment?: Environment;
  log: (message: string) => void;
}

async function waitUntil(isDone: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadlineMs = Date.now() + timeoutMs;
  while (!(await isDone())) {
    if (Date.now() > deadlineMs) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

export class HostLifecycle {
  constructor(private readonly options: HostLifecycleOptions) {}

  // The choice is read again under the lock, so windows that react at the same time all end at the latest one.
  apply(isWanted: () => boolean): Promise<SetupOutcome> {
    return this.underLock(isWanted, (isTurningOn) => (isTurningOn ? this.turnOn() : this.turnOff()));
  }

  remove(): Promise<SetupOutcome> {
    const { directory, loginEntryName } = this.options;
    return this.underLock(
      () => false,
      async () => {
        await removeLoginEntry(loginEntryName);
        await this.stopHost();
        await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      },
    );
  }

  // Turning on writes the start script first and turning off deletes it last, so it marks any work that is left.
  isTurnOffNeeded(): boolean {
    const { directory } = this.options;
    return fs.existsSync(startScriptPath(directory)) || hasUnfinishedInstall(directory);
  }

  async status(): Promise<HostStatus | undefined> {
    try {
      return await this.withHost((connection) => connection.status());
    } catch {
      return undefined;
    }
  }

  // Opening the port waits for Tailscale, so the answer can take a while.
  async offerPairing(): Promise<PairingOffer> {
    const reply = await this.withHost((connection) => connection.request({ type: "offerPairing" }), PAIRING_OFFER_TIMEOUT_MS);
    if (reply?.pairing === undefined) {
      throw new Error("The host is not running.");
    }
    return reply.pairing;
  }

  async withdrawPairing(): Promise<void> {
    await this.ask({ type: "withdrawPairing" });
  }

  async revokePhone(phoneId: string): Promise<void> {
    await this.ask({ type: "revokePhone", phoneId });
  }

  private underLock(isWanted: () => boolean, work: (isTurningOn: boolean) => Promise<void>): Promise<SetupOutcome> {
    return withSetupLock(this.options.directory, isWanted, async () => {
      const isTurnedOn = isWanted();
      try {
        await work(isTurnedOn);
        return { isTurnedOn };
      } catch (error) {
        return { isTurnedOn, failure: error instanceof Error ? error.message : String(error) };
      }
    });
  }

  private async turnOn(): Promise<void> {
    const { directory, shippedDir, loginEntryName, environment = process.env, log } = this.options;
    if ((await this.status())?.isDraining) {
      // A host that is already stopping refuses, and a new one starts below.
      await this.ask({ type: "cancelDrain" }).catch(() => undefined);
    }
    const tools = await findNodeTools(environment);
    const { build, buildDir } = await ensureNewestHost(shippedDir, directory, tools, environment, log);
    fs.writeFileSync(startScriptPath(directory), startScriptText(tools.nodePath, buildDir, directory));
    await addLoginEntry(loginEntryName, loginCommandLine(directory));
    await this.runBuild(build);
  }

  private async turnOff(): Promise<void> {
    const { directory, loginEntryName } = this.options;
    await removeLoginEntry(loginEntryName);
    const isHostRunning = (await this.ask({ type: "drain" })) !== undefined;
    if (!isHostRunning) {
      // A running host deletes it after its last session, and a crashed one left it behind.
      await fs.promises.rm(claudeSettingsPath(directory), { force: true });
    }
    await removeUnfinishedInstall(directory);
    await fs.promises.rm(startScriptPath(directory), { force: true });
  }

  private async runBuild(build: HostBuild): Promise<void> {
    const { directory, log } = this.options;
    const askedAtMs = Date.now();
    const running = await this.status();
    if (running === undefined) {
      await startHostHidden(directory);
    } else if (running.buildHash !== build.contentHash) {
      log(`Host ${build.contentHash} takes over once the running host has no sessions`);
      await this.ask({ type: "replaceWhenIdle" });
    }
    let isBuildRunning = false;
    const isSettled = await waitUntil(async () => {
      const status = await this.status();
      isBuildRunning = status?.buildHash === build.contentHash;
      return isBuildRunning || (status !== undefined && status.sessionCount > 0);
    }, HOST_START_TIMEOUT_MS);
    if (!isSettled) {
      throw new Error(this.startFailure(askedAtMs));
    }
    if (isBuildRunning) {
      await removeOtherBuilds(directory, build);
    }
  }

  private startFailure(askedAtMs: number): string {
    const logPath = hostLogPath(this.options.directory);
    const isLogFresh = fs.existsSync(logPath) && fs.statSync(logPath).mtimeMs >= askedAtMs;
    const lastLine = isLogFresh ? fs.readFileSync(logPath, "utf8").trim().split("\n").at(-1) : undefined;
    return lastLine ? `The host did not start: ${lastLine}` : "The host did not start.";
  }

  private async stopHost(): Promise<void> {
    const hostPid = (await readHostEndpoint(this.options.directory))?.pid;
    const reply = await this.ask({ type: "shutdown" });
    if (reply !== undefined && hostPid !== undefined && !(await waitUntil(async () => !isProcessAlive(hostPid), HOST_STOP_TIMEOUT_MS))) {
      throw new Error("The host did not stop, so its folder was kept.");
    }
  }

  private ask(request: HostRequest): Promise<unknown> {
    return this.withHost((connection) => connection.request(request));
  }

  private async withHost<Answer>(
    use: (connection: HostConnection) => Promise<Answer>,
    timeoutMs = HOST_ANSWER_TIMEOUT_MS,
  ): Promise<Answer | undefined> {
    const endpoint = await readHostEndpoint(this.options.directory);
    if (endpoint === undefined || !isProcessAlive(endpoint.pid)) {
      return undefined;
    }
    let connection: HostConnection;
    try {
      connection = await HostConnection.open(endpoint, process.pid, timeoutMs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw new Error("The host is not answering.", { cause: error });
    }
    try {
      return await use(connection);
    } finally {
      connection.close();
    }
  }
}