import { execFile, execFileSync } from "child_process";
import { randomBytes } from "crypto";
import * as esbuild from "esbuild";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { promisify } from "util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../../host/src/hostConnection";
import { HostEndpoint, readHostEndpoint } from "../../host/src/hostEndpoint";
import { claudeSettingsPath, claudeSettingsWithLimitsPath, limitsScriptPath, readHostBuild, startScriptPath } from "../../host/src/hostFiles";
import { isolateHostScript } from "../../host/test/isolatedEnvironment";
import { npmFailureReason } from "../../src/hostInstall";
import { HostLifecycle } from "../../src/hostLifecycle";
import { hasStartTask, removeStartTask } from "../../src/hostStartTask";
import { isProcessAlive } from "../../src/processTable";

const REPO_DIR = path.join(__dirname, "..", "..");
const CAN_BUILD_HOST = process.platform === "win32" && fs.existsSync(path.join(REPO_DIR, "host", "node_modules"));
const RUN_KEY = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const TEST_TIMEOUT_MS = 180_000;

let buildsDir: string;
let shippedDir: string;
let applySwitchScript: string;
let installEnvironment: NodeJS.ProcessEnv;
let workDir: string;
let directory: string;
let startTaskName: string;
let logLines: string[];
const hostPids = new Set<number>();

async function waitUntil(isDone: () => boolean | Promise<boolean>, what: string, limitMs = 30_000): Promise<void> {
  const deadlineMs = Date.now() + limitMs;
  while (!(await isDone())) {
    if (Date.now() > deadlineMs) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function lifecycleOf(changes: { shippedDir?: string; environment?: NodeJS.ProcessEnv; ownerId?: string } = {}): HostLifecycle {
  const log = (message: string): number => logLines.push(message);
  return new HostLifecycle({ directory, shippedDir, startTaskName, ownerId: "this window", environment: installEnvironment, log, ...changes });
}

async function hostEndpoint(): Promise<HostEndpoint> {
  const endpoint = await readHostEndpoint(directory);
  if (endpoint === undefined) {
    throw new Error("The host is not running");
  }
  hostPids.add(endpoint.pid);
  return endpoint;
}

async function withHost<Answer>(use: (connection: HostConnection) => Promise<Answer>): Promise<Answer> {
  const connection = await HostConnection.open(await hostEndpoint());
  try {
    return await use(connection);
  } finally {
    connection.close();
  }
}

async function startSession(sessionId: string): Promise<number> {
  const launch = { sessionId, file: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: os.tmpdir(), env: {}, cols: 80, rows: 24 };
  return withHost(async (connection) => {
    await connection.request({ type: "start", launch });
    return (await connection.listSessions()).find((session) => session.sessionId === sessionId)?.pid ?? 0;
  });
}

function endSession(sessionId: string): Promise<unknown> {
  return withHost((connection) => connection.request({ type: "end", sessionId }));
}

async function shippedDirWithChange(name: string): Promise<string> {
  const changedDir = path.join(workDir, name);
  fs.cpSync(shippedDir, changedDir, { recursive: true });
  const build = { contentHash: name, builtAtMs: Date.now() };
  fs.writeFileSync(path.join(changedDir, "build.json"), JSON.stringify(build));
  return changedDir;
}

function powershell(command: string, environment: NodeJS.ProcessEnv = {}): string {
  const args = ["-NoProfile", "-Command", command];
  return execFileSync("powershell.exe", args, { encoding: "utf8", env: { ...process.env, ...environment } }).trim();
}

describe("without a running host", () => {
  it("says that a phone was not removed", async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-no-host-"));
    const lifecycle = new HostLifecycle({ directory: emptyDir, shippedDir: "", startTaskName: "", ownerId: "", log: () => undefined });
    await expect(lifecycle.revokePhone("phone")).rejects.toThrow(/Remove the phone again/);
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });
});

describe.runIf(CAN_BUILD_HOST)("a real host", { timeout: TEST_TIMEOUT_MS }, () => {
  beforeAll(async () => {
    buildsDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-host-build-"));
    shippedDir = path.join(buildsDir, "shipped");
    const buildScript = pathToFileURL(path.join(REPO_DIR, "scripts", "buildHost.mjs")).href;
    const { buildHost } = (await import(buildScript)) as { buildHost: (outputDir: string) => Promise<void> };
    await buildHost(shippedDir);
    isolateHostScript(path.join(shippedDir, "cli.js"), buildsDir);
    const npmFiles = { npm_config_cache: path.join(buildsDir, "npm-cache"), npm_config_userconfig: path.join(buildsDir, ".npmrc") };
    installEnvironment = { ...process.env, ...npmFiles };
    applySwitchScript = path.join(buildsDir, "applySwitch.js");
    await esbuild.build({
      entryPoints: [path.join(REPO_DIR, "test", "fixtures", "applySwitch.ts")],
      bundle: true,
      outfile: applySwitchScript,
      platform: "node",
    });
  }, TEST_TIMEOUT_MS);

  afterAll(() => fs.rmSync(buildsDir, { recursive: true, force: true, maxRetries: 10 }));

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-switch-é-"));
    directory = path.join(workDir, "host");
    startTaskName = `Overseer test ${randomBytes(6).toString("hex")}`;
    logLines = [];
  });

  afterEach(async () => {
    const outcome = await lifecycleOf().remove();
    await removeStartTask(startTaskName);
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    expect(outcome).toEqual({ isTurnedOn: false });
    expect([...hostPids].filter(isProcessAlive)).toEqual([]);
    hostPids.clear();
  }, TEST_TIMEOUT_MS);

  it("clears what a crashed host left for Claude when it turns off", async () => {
    fs.mkdirSync(directory);
    fs.writeFileSync(startScriptPath(directory), "");
    const claudeFiles = [claudeSettingsPath(directory), claudeSettingsWithLimitsPath(directory), limitsScriptPath(directory)];
    claudeFiles.forEach((file) => fs.writeFileSync(file, "{}"));
    expect(await lifecycleOf().apply(() => false)).toEqual({ isTurnedOn: false });
    expect(claudeFiles.filter((file) => fs.existsSync(file))).toEqual([]);
  });

  it("leaves nothing on disk or at login while the switch is off", async () => {
    const lifecycle = lifecycleOf();
    expect(lifecycle.isTurnOffNeeded()).toBe(false);
    expect(await lifecycle.status()).toBeUndefined();
    expect(await lifecycle.apply(() => false)).toEqual({ isTurnedOn: false });
    expect(fs.existsSync(directory)).toBe(false);
    expect(await hasStartTask(startTaskName)).toBe(false);
  });

  it("installs, starts, drains, cancels the drain, drains again and removes, with no session lost", async () => {
    const lifecycle = lifecycleOf();
    expect(await lifecycle.apply(() => true)).toEqual({ isTurnedOn: true });
    expect(await hasStartTask(startTaskName)).toBe(true);
    expect(lifecycle.isTurnedOnElsewhere()).toBe(false);
    expect(lifecycleOf({ ownerId: "another profile" }).isTurnedOnElsewhere()).toBe(true);
    const { pid: hostPid } = await hostEndpoint();
    await expect(lifecycle.offerPairing()).rejects.toThrow("Tailscale isn't installed on this computer.");
    const sessionPid = await startSession("one");

    expect(await lifecycle.apply(() => false)).toEqual({ isTurnedOn: false });
    expect(await hasStartTask(startTaskName)).toBe(false);
    expect(lifecycle.isTurnOffNeeded() || lifecycleOf({ ownerId: "another profile" }).isTurnedOnElsewhere()).toBe(false);
    expect(await lifecycle.status()).toMatchObject({ isDraining: true, sessionCount: 1 });
    await expect(startSession("refused")).rejects.toThrow(/off/);

    expect(await lifecycle.apply(() => true)).toEqual({ isTurnedOn: true });
    expect(await hasStartTask(startTaskName)).toBe(true);
    expect((await hostEndpoint()).pid).toBe(hostPid);
    expect(await lifecycle.status()).toMatchObject({ isDraining: false, sessionCount: 1 });
    expect(isProcessAlive(sessionPid)).toBe(true);
    await startSession("two");

    await lifecycle.apply(() => false);
    await endSession("one");
    await waitUntil(async () => (await lifecycle.status())?.sessionCount === 1, "the first session to end");
    expect(isProcessAlive(hostPid)).toBe(true);
    await endSession("two");
    await waitUntil(() => !isProcessAlive(hostPid), "the host to exit");
    expect(logLines.filter((line) => line.startsWith("Installing"))).toHaveLength(1);

    expect(await lifecycle.apply(() => true)).toEqual({ isTurnedOn: true });
    const lastSessionPid = await startSession("three");
    expect(await lifecycle.remove()).toEqual({ isTurnedOn: false });
    expect(isProcessAlive(lastSessionPid)).toBe(false);
    expect(fs.existsSync(directory)).toBe(false);
    expect(await hasStartTask(startTaskName)).toBe(false);
  });

  it("installs and starts once when several windows turn it on together", async () => {
    const runs = await Promise.all(
      Array.from({ length: 4 }, () =>
        promisify(execFile)(process.execPath, [applySwitchScript, directory, shippedDir, startTaskName, "on"], { env: installEnvironment }),
      ),
    );
    const output = runs.map(({ stdout }) => stdout);
    expect(output.filter((text) => text.includes("Installing host"))).toHaveLength(1);
    expect(output.every((text) => text.trim().endsWith('{"isTurnedOn":true}'))).toBe(true);
    await hostEndpoint();
    const hostCount = powershell(
      "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:TEST_HOST_DIR) -and $_.CommandLine.Contains(' serve ') }).Count",
      { TEST_HOST_DIR: directory },
    );
    expect(hostCount).toBe("1");
  });

  it("lets a newer host take over only after the old host's last session ends", async () => {
    await lifecycleOf().apply(() => true);
    const { pid: oldHostPid } = await hostEndpoint();
    const sessionPid = await startSession("one");
    const updated = lifecycleOf({ shippedDir: await shippedDirWithChange("updated") });

    expect(await updated.apply(() => true)).toEqual({ isTurnedOn: true });
    expect((await hostEndpoint()).pid).toBe(oldHostPid);
    expect(isProcessAlive(sessionPid)).toBe(true);
    await startSession("two");
    await lifecycleOf().apply(() => true);
    await endSession("one");
    await endSession("two");
    await waitUntil(async () => (await updated.status())?.buildHash === "updated", "the new host");
    expect((await hostEndpoint()).pid).not.toBe(oldHostPid);

    await lifecycleOf().apply(() => true);
    expect((await updated.status())?.buildHash).toBe("updated");
    expect(fs.readdirSync(path.join(directory, "versions"))).toEqual(["updated"]);
  });

  it("is started again by Windows within a minute after a crash, hidden and with no administrator rights", async () => {
    powershell(`Set-ItemProperty '${RUN_KEY}' '${startTaskName}' 'an earlier version'`);
    const lifecycle = lifecycleOf();
    await lifecycle.apply(() => true);
    expect(powershell(`(Get-Item '${RUN_KEY}').Property -contains '${startTaskName}'`)).toBe("False");
    const { pid: firstHostPid } = await hostEndpoint();

    process.kill(firstHostPid, "SIGKILL");
    await waitUntil(() => !isProcessAlive(firstHostPid), "the first host to stop");
    await waitUntil(async () => (await lifecycle.status()) !== undefined, "Windows to start the host again", 90_000);
    const { pid } = await hostEndpoint();
    expect(pid).not.toBe(firstHostPid);
    await expect(lifecycle.offerPairing()).rejects.toThrow("Tailscale isn't installed on this computer.");
    expect(powershell(`$started = Get-Process -Id ${pid}; "$($started.MainWindowHandle) $($started.PriorityClass)"`)).toBe("0 Normal");
  });

  it("starts no second host while one runs", async () => {
    await lifecycleOf().apply(() => true);
    const { pid } = await hostEndpoint();
    const started = powershell(
      `schtasks /run /tn '${startTaskName}' | Out-Null; foreach ($i in 1..30) { Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:TEST_HOST_DIR) -and $_.CommandLine.Contains(' serve ') } |
        ForEach-Object { $_.ProcessId }; Start-Sleep -Milliseconds 100 }`,
      { TEST_HOST_DIR: directory },
    );
    expect([...new Set(started.split(/\s+/))]).toEqual([String(pid)]);
  });

  it("names what is missing or failed, and leaves nothing behind", async () => {
    const nodeOnlyDir = path.join(workDir, "node-only");
    fs.mkdirSync(nodeOnlyDir);
    fs.copyFileSync(process.execPath, path.join(nodeOnlyDir, "node.exe"));
    const { ProgramFiles: _programFiles, ...bareEnvironment } = process.env;
    const plainEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_config_/i.test(name)));
    const offline = { npm_config_registry: "http://127.0.0.1:9/", npm_config_cache: path.join(workDir, "npm-cache") };
    const failureWith = async (environment: NodeJS.ProcessEnv, badShippedDir = shippedDir): Promise<string | undefined> => {
      const { failure } = await lifecycleOf({ environment, shippedDir: badShippedDir }).apply(() => true);
      expect({ failure, isInstalled: fs.existsSync(directory) }).toMatchObject({ isInstalled: false });
      expect(await hasStartTask(startTaskName)).toBe(false);
      return failure;
    };
    expect(await failureWith({ ...bareEnvironment, PATH: "", Path: "" })).toMatch(/needs Node\.js 22 or later, and it was not found/);
    expect(await failureWith({ ...bareEnvironment, PATH: nodeOnlyDir, Path: nodeOnlyDir })).toMatch(/needs npm/);
    expect(await failureWith({ ...plainEnvironment, ...offline })).toMatch(/could not reach its registry/);

    const brokenDir = await shippedDirWithChange("broken");
    fs.writeFileSync(path.join(brokenDir, "package-lock.json"), "{}");
    expect(await failureWith(process.env, brokenDir)).toMatch(/could not install the host's terminal package/);
  });

  it("keeps the running host when an update fails to install", async () => {
    await lifecycleOf().apply(() => true);
    const { pid: hostPid } = await hostEndpoint();
    const brokenDir = await shippedDirWithChange("broken");
    fs.writeFileSync(path.join(brokenDir, "package-lock.json"), "{}");
    expect((await lifecycleOf({ shippedDir: brokenDir }).apply(() => true)).failure).toMatch(/could not install/);
    expect((await hostEndpoint()).pid).toBe(hostPid);
    expect(fs.readdirSync(path.join(directory, "versions"))).toEqual([readHostBuild(shippedDir)?.contentHash]);
    expect(fs.existsSync(path.join(directory, "installing"))).toBe(false);
    expect(fs.existsSync(startScriptPath(directory))).toBe(true);
  });

  it("starts again after a crash left its endpoint file behind", async () => {
    const lifecycle = lifecycleOf();
    await lifecycle.apply(() => true);
    const { pid: crashedPid } = await hostEndpoint();
    process.kill(crashedPid, "SIGKILL");
    await waitUntil(() => !isProcessAlive(crashedPid), "the crash");
    expect(await lifecycle.status()).toBeUndefined();
    expect(await lifecycle.apply(() => true)).toEqual({ isTurnedOn: true });
    expect((await hostEndpoint()).pid).not.toBe(crashedPid);
  });
});

describe("npmFailureReason", () => {
  it("picks the reason out of npm's output", () => {
    expect(npmFailureReason("npm error code ENOTFOUND\nnpm error network request failed")).toContain("network connection");
    expect(npmFailureReason("npm error code EPERM\nnpm error syscall open\nnpm error operation not permitted\n")).toBe(
      "npm could not install the host's terminal package: operation not permitted",
    );
    expect(npmFailureReason("")).toBe("npm could not install the host's terminal package.");
  });
});
