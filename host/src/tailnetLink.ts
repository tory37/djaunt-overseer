import { ChildProcess, execFile, spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { PhoneLink } from "./protocol";

const COMMAND_TIMEOUT_MS = 10_000;
const FORWARD_START_TIMEOUT_MS = 15_000;
const FORWARD_POLL_MS = 200;
const MAX_FORWARD_ERROR_CHARS = 2_000;
const WAITING_CHECKS_PER_SETTLED_CHECK = 3;
const TAILSCALE_EXECUTABLE = "tailscale.exe";

const REASON_BY_BACKEND_STATE: Record<string, string> = {
  NeedsLogin: "Tailscale is signed out. Sign in to Tailscale on this computer.",
  NeedsMachineAuth: "This computer waits for approval in your Tailscale admin page.",
  Stopped: "Tailscale is turned off. Connect it on this computer.",
  Starting: "Tailscale is starting.",
  NoState: "Tailscale is starting.",
};

export interface TailscaleCommand {
  file: string;
  args: string[];
}

export interface TailnetIdentity {
  hostName?: string;
  addresses: string[];
}

interface TailscaleStatus {
  BackendState?: string;
  Self?: { DNSName?: string; TailscaleIPs?: string[] | null } | null;
}

interface PortConfig {
  TCP?: Record<string, { TCPForward?: string }> | null;
  AllowFunnel?: Record<string, boolean> | null;
}

interface ServeConfig extends PortConfig {
  Foreground?: Record<string, PortConfig> | null;
}

export interface TailnetLinkOptions {
  port: number;
  checkMs: number;
  findTailscale: () => TailscaleCommand | undefined;
  log: (message: string) => void;
}

class NotReady extends Error {}

export function findTailscale(environment: NodeJS.ProcessEnv = process.env): TailscaleCommand | undefined {
  const pathDirs = (environment.PATH ?? environment.Path ?? "").split(path.delimiter).filter((directory) => directory !== "");
  const installDir = path.join(environment.ProgramFiles ?? "C:\\Program Files", "Tailscale");
  const file = [installDir, ...pathDirs].map((directory) => path.join(directory, TAILSCALE_EXECUTABLE)).find((candidate) => fs.existsSync(candidate));
  return file === undefined ? undefined : { file, args: [] };
}

function runTailscale(tailscale: TailscaleCommand, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(tailscale.file, [...tailscale.args, ...args], { timeout: COMMAND_TIMEOUT_MS, windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
}

async function readTailscaleJson<Answer>(tailscale: TailscaleCommand, args: string[]): Promise<Answer> {
  try {
    return ((JSON.parse(await runTailscale(tailscale, args)) as Answer | null) ?? {}) as Answer;
  } catch {
    throw new NotReady("Tailscale isn't running.");
  }
}

async function readIdentity(tailscale: TailscaleCommand): Promise<TailnetIdentity> {
  const { BackendState, Self } = await readTailscaleJson<TailscaleStatus>(tailscale, ["status", "--json"]);
  if (BackendState !== "Running") {
    throw new NotReady(REASON_BY_BACKEND_STATE[BackendState ?? ""] ?? "Tailscale isn't connected.");
  }
  const addresses = Self?.TailscaleIPs ?? [];
  if (addresses.length === 0) {
    throw new NotReady("Tailscale gave this computer no address yet.");
  }
  return { hostName: Self?.DNSName?.replace(/\.$/, "") || undefined, addresses };
}

// `tailscale serve` without --bg lives only as long as its process, so it never touches the user's saved Serve settings.
// Windows ends it with the host, also after a crash, because it isn't detached.
class TailnetForward {
  private readonly forwarder: ChildProcess;
  private errorText = "";

  constructor(tailscale: TailscaleCommand, port: number, readonly target: string) {
    this.forwarder = spawn(tailscale.file, [...tailscale.args, "serve", `--tcp=${port}`, `tcp://${target}`], {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    this.forwarder.stderr?.on("data", (chunk: Buffer) => (this.errorText = (this.errorText + String(chunk)).slice(-MAX_FORWARD_ERROR_CHARS)));
    this.forwarder.on("error", (error) => (this.errorText = error.message));
  }

  get isRunning(): boolean {
    return this.forwarder.pid !== undefined && this.forwarder.exitCode === null && this.forwarder.signalCode === null;
  }

  get failure(): string {
    return this.errorText.trim();
  }

  stop(): void {
    if (this.isRunning) {
      this.forwarder.kill();
    }
  }
}

export class TailnetLink {
  onChange: () => void = () => undefined;
  identity: TailnetIdentity | undefined;
  private link: PhoneLink = { kind: "waiting", reason: "Looking for Tailscale." };
  private target: string | undefined;
  private forward: TailnetForward | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private isStopped = false;

  constructor(private readonly options: TailnetLinkOptions) {}

  get state(): PhoneLink {
    return this.link;
  }

  // Phones reach the target, a port on this computer only, for as long as one is set.
  setTarget(target: string | undefined): void {
    this.target = target;
    if (target === undefined) {
      this.stopForward();
    }
  }

  async check(): Promise<void> {
    if (this.running !== undefined) {
      await this.running;
    }
    this.running ??= this.checkOnce().finally(() => (this.running = undefined));
    await this.running;
  }

  stop(): void {
    this.isStopped = true;
    clearTimeout(this.timer);
    this.setTarget(undefined);
  }

  private async checkOnce(): Promise<void> {
    clearTimeout(this.timer);
    const link = await this.connect().catch((error: Error): PhoneLink => {
      if (!(error instanceof NotReady)) {
        this.options.log(`Tailscale check failed: ${error.message}`);
      }
      this.stopForward();
      return { kind: "waiting", reason: error instanceof NotReady ? error.message : "Tailscale could not be read." };
    });
    if (this.isStopped) {
      this.stopForward();
      return;
    }
    const hasChanged = JSON.stringify(link) !== JSON.stringify(this.link);
    this.link = link;
    if (hasChanged) {
      this.options.log(link.kind === "waiting" ? `phones: ${link.reason}` : `phones: ${link.kind}`);
      this.onChange();
    }
    const { checkMs } = this.options;
    this.timer = setTimeout(() => void this.check(), link.kind === "waiting" ? checkMs / WAITING_CHECKS_PER_SETTLED_CHECK : checkMs);
  }

  private async connect(): Promise<PhoneLink> {
    const tailscale = this.options.findTailscale();
    if (tailscale === undefined) {
      throw new NotReady("Tailscale isn't installed on this computer.");
    }
    this.identity = await readIdentity(tailscale);
    if (this.target === undefined) {
      return { kind: "ready" };
    }
    await this.openForward(tailscale, this.target);
    return { kind: "open", address: this.identity.hostName ?? this.identity.addresses[0], port: this.options.port };
  }

  private async openForward(tailscale: TailscaleCommand, target: string): Promise<void> {
    if (this.forward !== undefined && (!this.forward.isRunning || this.forward.target !== target)) {
      this.stopForward();
    }
    const deadlineMs = Date.now() + FORWARD_START_TIMEOUT_MS;
    while (!(await this.isForwarding(tailscale, target))) {
      if (this.target !== target || this.isStopped || Date.now() > deadlineMs) {
        throw new NotReady("Tailscale did not open the connection yet.");
      }
      this.forward ??= new TailnetForward(tailscale, this.options.port, target);
      if (!this.forward.isRunning) {
        this.options.log(`tailscale serve stopped: ${this.forward.failure}`);
        throw new NotReady("Tailscale could not open the connection. The host log has its answer.");
      }
      await new Promise((resolve) => setTimeout(resolve, FORWARD_POLL_MS));
    }
  }

  private async isForwarding(tailscale: TailscaleCommand, target: string): Promise<boolean> {
    const { port } = this.options;
    const serveConfig = await readTailscaleJson<ServeConfig>(tailscale, ["serve", "status", "--json"]);
    const isFunnelled = [serveConfig, ...Object.values(serveConfig.Foreground ?? {})].some(({ AllowFunnel }) =>
      Object.entries(AllowFunnel ?? {}).some(([hostAndPort, isAllowed]) => isAllowed && hostAndPort.endsWith(`:${port}`)),
    );
    if (isFunnelled) {
      throw new NotReady(`Tailscale Funnel opens port ${port} to the internet. Turn that Funnel off first.`);
    }
    if (serveConfig.TCP?.[port] !== undefined) {
      throw new NotReady(`Your own Tailscale Serve settings already use port ${port}.`);
    }
    const isForwarded = Object.values(serveConfig.Foreground ?? {}).some(({ TCP }) => TCP?.[port]?.TCPForward === target);
    return isForwarded && this.forward?.isRunning === true;
  }

  private stopForward(): void {
    this.forward?.stop();
    this.forward = undefined;
  }
}
