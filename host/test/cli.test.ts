import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as pty from "node-pty";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../src/hostConnection";
import { HOST_DIR_ENV_VAR, HostEndpoint, readHostEndpoint } from "../src/hostEndpoint";
import { TestTerminal, waitUntil } from "./testTerminal";

const CLI = path.join(__dirname, "..", "dist", "cli.js");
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

  constructor(sessionId: string) {
    this.shell = pty.spawn(process.execPath, [CLI, "attach", sessionId], { ...SIZE, env: environment, cwd: workDir });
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

function startSample(): void {
  expect(runCli("start", "one", "--cwd", workDir, "--", process.execPath, SAMPLE_PROGRAM)).toMatchObject({ status: 0 });
}

beforeEach(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-host-cli-"));
  const hostDir = path.join(workDir, "host");
  environment = { ...process.env, [HOST_DIR_ENV_VAR]: hostDir };
  spawn(process.execPath, [CLI, "serve"], { env: environment, detached: true, stdio: "ignore", windowsHide: true }).unref();
  await waitUntil(async () => (await readHostEndpoint(hostDir)) !== undefined, "the host to start");
  endpoint = (await readHostEndpoint(hostDir)) as HostEndpoint;
});

afterEach(async () => {
  openTabs.splice(0).forEach((tab) => tab.kill());
  expect(runCli("stop")).toMatchObject({ status: 0 });
  await waitUntil(() => {
    try {
      process.kill(endpoint.pid, 0);
      return false;
    } catch {
      return true;
    }
  }, "the host to stop");
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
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

describe("serve", () => {
  it("refuses to start a second host", () => {
    expect(runCli("serve")).toMatchObject({ status: 1, output: expect.stringContaining("already running") });
  });
});
