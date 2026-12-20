import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as pty from "node-pty";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../src/hostConnection";
import { HOST_DIR_ENV_VAR, HostEndpoint, readHostEndpoint } from "../src/hostEndpoint";
import { openHostLog } from "../src/hostLog";
import { isolatedEnvironment } from "./isolatedEnvironment";
import { descendantNames } from "./processTree";
import { TestTerminal, waitUntil } from "./testTerminal";

const CLI = path.join(__dirname, "..", "dist", "host", "src", "cli.js");
const SAMPLE_PROGRAM = path.join(__dirname, "fixtures", "sampleProgram.js");
const SIZE = { cols: 100, rows: 30 };

let workDir: string;
let environment: NodeJS.ProcessEnv;
let endpoint: HostEndpoint;
const openTabs: Tab[] = [];

function runCli(...args: string[]): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { env: environment, encoding: "utf8", timeout: 20_000 });
  return { status, output: stdout + stderr };
}

class Tab {
  readonly terminal = new TestTerminal(SIZE);
  exitCode: number | undefined;
  private isKilled = false;
  private readonly shell: pty.IPty;

  constructor(sessionId: string, command = "attach") {
    this.shell = pty.spawn(process.execPath, [CLI, command, sessionId], { ...SIZE, env: environment, cwd: workDir });
    this.shell.onData((output) => void this.terminal.write(output));
    this.shell.onExit(({ exitCode }) => (this.exitCode = exitCode));
    openTabs.push(this);
  }

  get pid(): number {
    return this.shell.pid;
  }

  type(data: string): void {
    this.shell.write(data);
  }

  resize(cols: number, rows: number): void {
    this.terminal.resize({ cols, rows });
    this.shell.resize(cols, rows);
  }

  kill(): void {
    if (this.exitCode === undefined && !this.isKilled) {
      this.isKilled = true;
      process.kill(this.shell.pid);
    }
  }
}

function startSample(sessionId = "one"): void {
  expect(runCli("start", sessionId, "--cwd", workDir, "--", process.execPath, SAMPLE_PROGRAM)).toMatchObject({ status: 0 });
}

beforeEach(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-host-cli-"));
  const hostDir = path.join(workDir, "host");
  environment = { ...isolatedEnvironment(workDir), [HOST_DIR_ENV_VAR]: hostDir };
  spawn(process.execPath, [CLI, "serve"], { env: environment, detached: true, stdio: "ignore", windowsHide: true }).unref();
  await waitUntil(async () => (await readHostEndpoint(hostDir)) !== undefined, "the host to start");
  endpoint = (await readHostEndpoint(hostDir)) as HostEndpoint;
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  openTabs.splice(0).forEach((tab) => tab.kill());
  if (isAlive(endpoint.pid)) {
    expect(runCli("stop")).toMatchObject({ status: 0 });
  }
  await waitUntil(() => !isAlive(endpoint.pid), "the host to stop");
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe("the hook file for Claude", () => {
  it("is there while the host runs, and goes when it stops", async () => {
    const hostDir = path.join(workDir, "host");
    const settingsPath = path.join(hostDir, "claude-settings.json");
    const { hooks } = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    expect(hooks.PermissionRequest[0].hooks[0]).toMatchObject({ command: process.execPath, args: [CLI, "permission-hook", hostDir] });
    expect(runCli("stop")).toMatchObject({ status: 0 });
    await waitUntil(() => !isAlive(endpoint.pid), "the host to stop");
    expect(fs.existsSync(settingsPath)).toBe(false);
  });
});

describe("a host that Windows starts", () => {
  it("stops by itself when Mobile was turned off meanwhile, and runs on when it is on", async () => {
    const hostDir = path.join(workDir, "started");
    const startHost = (): ReturnType<typeof runCli> => runCli("serve", hostDir, "only-while-on");
    expect(startHost()).toMatchObject({ status: 0, output: expect.stringContaining("stopped: drained") });
    expect(await readHostEndpoint(hostDir)).toBeUndefined();
    fs.writeFileSync(path.join(hostDir, "start-host.js"), "");
    const host = spawn(process.execPath, [CLI, "serve", hostDir, "only-while-on"], { env: environment, stdio: "ignore", windowsHide: true });
    await waitUntil(async () => (await readHostEndpoint(hostDir)) !== undefined, "the host to start");
    const connection = await HostConnection.open((await readHostEndpoint(hostDir)) as HostEndpoint);
    expect(await connection.status()).toMatchObject({ isDraining: false });
    connection.close();
    host.kill();
    await waitUntil(() => host.exitCode !== null || host.signalCode !== null, "the host to stop");
  });
});

describe("attach in a terminal tab", () => {
  it("shows the session, forwards keys untouched and exits with the session's exit code", async () => {
    startSample();
    const tab = new Tab("one");
    await tab.terminal.sees("ready");
    tab.type("\x03");
    await tab.terminal.sees('got "\\u0003"');
    tab.type("\x1b[A");
    await tab.terminal.sees('got "\\u001b[A"');
    tab.type("\u00e9\u{1F600}");
    await tab.terminal.sees('got "\u00e9\u{1F600}"');
    tab.type("\x1b[200~two\rlines\x1b[201~");
    await tab.terminal.sees('got "\\u001b[200~two\\rlines\\u001b[201~"');
    tab.type("q");
    await waitUntil(() => tab.exitCode !== undefined, "the tab to exit");
    expect(tab.exitCode).toBe(7);
  });

  it("forwards a resize", async () => {
    startSample();
    const tab = new Tab("one");
    await tab.terminal.sees("ready");
    tab.resize(90, 25);
    await tab.terminal.sees("size 90x25");
  });

  it("outlives killed tabs and lists each tab's pid", async () => {
    startSample();
    const firstTab = new Tab("one");
    await firstTab.terminal.sees("ready");
    firstTab.type("before");
    await firstTab.terminal.sees('got "before"');
    const control = await HostConnection.open(endpoint);
    expect((await control.listSessions())[0].clientPids).toEqual([firstTab.pid]);
    firstTab.kill();
    await waitUntil(async () => (await control.listSessions())[0].clientPids.length === 0, "the tab to leave");
    control.close();
    const secondTab = new Tab("one");
    await secondTab.terminal.sees('got "before"');
    secondTab.type("after");
    await secondTab.terminal.sees('got "after"');
  });

  it("says so when the session does not exist", async () => {
    const tab = new Tab("missing");
    await waitUntil(() => tab.exitCode !== undefined, "the tab to exit");
    expect(tab.exitCode).toBe(1);
    expect(await tab.terminal.text()).toContain("no session missing");
  });
});

describe("a host crash while a program starts", () => {
  it("leaves no program behind", async () => {
    const control = await HostConnection.open(endpoint);
    const launch = { file: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: workDir, env: {}, cols: 80, rows: 24 };
    await control.request({ type: "start", launch: { sessionId: "one", ...launch } });
    const [{ pid }] = await control.listSessions();
    process.kill(endpoint.pid, "SIGKILL");
    await waitUntil(() => !isAlive(pid), "the program to end");
  });
});

describe("a tab opened before its session starts", () => {
  it("shows the session once it runs, and passes on what was typed meanwhile", async () => {
    const tab = new Tab("one", "tab");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    tab.type("early");
    startSample();
    await tab.terminal.sees('got "early"');
    expect(await tab.terminal.text()).not.toContain("no session");
    tab.type("q");
    await waitUntil(() => tab.exitCode !== undefined, "the tab to exit");
    expect(tab.exitCode).toBe(7);
  });
});

describe("the host log", () => {
  it("drops its oldest lines at its size limit, while the host runs", () => {
    const logPath = path.join(workDir, "small.log");
    const log = openHostLog(logPath, 1_000);
    for (let line = 0; line < 200; line++) {
      log(`line ${line}`);
      expect(fs.statSync(logPath).size).toBeLessThanOrEqual(1_000);
    }
    log("x".repeat(5_000));
    expect(fs.statSync(logPath).size).toBeLessThanOrEqual(1_000);
    log("the last line");
    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(lines.at(-1)).toContain("the last line");
  });
});

describe("serve", () => {
  it("saves only the last sidebar snapshot, and deletes it when the switch goes off", async () => {
    const control = await HostConnection.open(endpoint);
    const snapshotFile = path.join(workDir, "host", "sidebar.json");
    const groups = [{ title: "Work \u00e9", sessionIds: ["one"] }];
    await control.request({ type: "publish", snapshot: { groups: [], sessions: [] } });
    await control.request({ type: "publish", snapshot: { groups, sessions: [] } });
    expect(JSON.parse(fs.readFileSync(snapshotFile, "utf8"))).toEqual({ groups, sessions: [], publisherPid: process.pid });
    await control.request({ type: "drain" });
    await waitUntil(() => !isAlive(endpoint.pid), "the host to stop");
    expect(fs.existsSync(snapshotFile)).toBe(false);
  });

  it("offers no pairing without Tailscale, says why, and opens and saves nothing for phones", async () => {
    const connection = await HostConnection.open(endpoint);
    await expect(connection.request({ type: "offerPairing" })).rejects.toThrow("Tailscale isn't installed on this computer.");
    expect(await connection.status()).toMatchObject({ phoneLink: { kind: "waiting", reason: "Tailscale isn't installed on this computer." }, phones: [] });
    connection.close();
    expect(fs.existsSync(path.join(workDir, "host", "phones.json"))).toBe(false);
  });

  it("refuses to start a second host", () => {
    expect(runCli("serve")).toMatchObject({ status: 1, output: expect.stringContaining("already running") });
  });
});

describe.runIf(process.platform === "win32")("helper processes", () => {
  function startProgram(sessionId: string, code: string): void {
    expect(runCli("start", sessionId, "--cwd", workDir, "--", process.execPath, "-e", code)).toMatchObject({ status: 0 });
  }

  it("leaves no helper or conhost behind when sessions exit by themselves or are ended", async () => {
    for (const sessionId of ["one", "two", "three"]) {
      startProgram(sessionId, "setTimeout(() => {}, 3000)");
    }
    startSample("ended");
    const control = await HostConnection.open(endpoint);
    expect(descendantNames(endpoint.pid).filter((name) => name === "conhost.exe").length).toBeGreaterThanOrEqual(4);
    await control.request({ type: "end", sessionId: "ended" });
    await waitUntil(async () => (await control.status()).sessionCount === 0, "the sessions to end");
    control.close();
    expect(descendantNames(endpoint.pid)).toEqual([]);
    expect(fs.readFileSync(path.join(workDir, "host", "host.log"), "utf8")).not.toMatch(/AttachConsole|Error/);
  });

  it("ends its sessions and helpers when the host crashes", async () => {
    startProgram("stubborn", 'for (const signal of ["SIGINT", "SIGHUP", "SIGBREAK"]) process.on(signal, () => {}); setInterval(() => {}, 1000)');
    startSample("one");
    const control = await HostConnection.open(endpoint);
    const programPids = (await control.listSessions()).map((session) => session.pid);
    expect(programPids).toHaveLength(2);
    process.kill(endpoint.pid, "SIGKILL");
    await waitUntil(() => !programPids.some(isAlive), "the programs to end");
    await waitUntil(() => descendantNames(endpoint.pid).length === 0, "the helpers to end");
  });
});