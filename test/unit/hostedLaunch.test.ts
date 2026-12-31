import { ChildProcess, spawn } from "child_process";
import * as esbuild from "esbuild";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HostConnection } from "../../host/src/hostConnection";
import { createHostDir, HOST_DIR_ENV_VAR, newHostEndpoint, readHostEndpoint, writeHostEndpoint } from "../../host/src/hostEndpoint";
import { HostRequest, SessionLaunch } from "../../host/src/protocol";
import { signInProof } from "../../host/src/signIn";
import { isolatedEnvironment } from "../../host/test/isolatedEnvironment";
import { addRowsForHostedSessions } from "../../src/hostedSessionRows";
import { readHostedSessions, refreshHostedSessions } from "../../src/hostedSessions";
import { Registry } from "../../src/registry";
import { startInHost } from "../../src/hostLaunch";
import { resolveLoginShell } from "../../src/loginShell";
import {
  adoptCliTerminals,
  attachHostedSession,
  endOtherCliSession,
  findSessionTerminal,
  followAdoptedLaunches,
  forgetHostFailure,
  isSessionRunningHere,
  killSession,
  matchTerminalsToSessions,
  nextCliAdoptionRetryMs,
  replaceTakenOverTab,
  resumeSession,
  sendSlashCommand,
  sessionIdOfTerminal,
  sessionKeyboard,
  startNewCodexSession,
  startNewSession,
  suspendSession,
  unpairedLaunchesThatMayRun,
} from "../../src/terminals";
import { fake, FakeTerminal, window } from "../fakes/vscode";

const HOST_PACKAGE_DIR = path.join(__dirname, "..", "..", "host");
const LOGIN_SHELL = resolveLoginShell(process.platform, process.env, fs.existsSync);
const CAN_RUN_HOST = process.platform === "win32" && LOGIN_SHELL !== undefined && fs.existsSync(path.join(HOST_PACKAGE_DIR, "node_modules"));
const SESSION_ID = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
const LOG = { appendLine: () => undefined } as unknown as vscode.OutputChannel;
const STAND_IN_CLI = `
const fs = require("fs");
const [, , logFile, ...args] = process.argv;
const note = (entry) => fs.appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
note({ args, env: process.env.OVERSEER_SESSION_ID });
process.stdin.setRawMode(true);
let typed = "";
process.stdin.on("data", (chunk) => {
  typed += chunk;
  note({ typed });
  if (typed.includes("/exit\\r") && !args.includes("stubborn")) process.exit(0);
});
`;

// Git Bash rebuilds PATH at login, and the real CLI must never be found from a test.
const LOGIN_PROFILE = "export PATH=\"$HOME/bin:/usr/bin:/bin\"\n";

interface CliNote {
  pid: number;
  args?: string[];
  env?: string;
  typed?: string;
}

class MemoryStore {
  private readonly values = new Map<string, unknown>();
  get<T>(key: string, fallback?: T): T | undefined {
    return (this.values.get(key) as T | undefined) ?? fallback;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }
}

let hostScriptDir: string;
let workDir: string;
let hostDirectory: string;
let cliLog: string;
let host: ChildProcess | undefined;

async function waitUntil(isDone: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadlineMs = Date.now() + 20_000;
  while (!(await isDone())) {
    if (Date.now() > deadlineMs) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function cliNotes(): CliNote[] {
  return fs.existsSync(cliLog) ? fs.readFileSync(cliLog, "utf8").trim().split("\n").map((line) => JSON.parse(line) as CliNote) : [];
}

function startedClis(): CliNote[] {
  return cliNotes().filter(({ args }) => args !== undefined);
}

async function startHost(): Promise<void> {
  const hostArgs = [path.join(hostScriptDir, "cli.js"), "serve", hostDirectory];
  host = spawn(process.execPath, hostArgs, { env: isolatedEnvironment(workDir), stdio: "ignore", windowsHide: true });
  await waitUntil(async () => (await readHostEndpoint(hostDirectory)) !== undefined, "the host to start");
}

async function askHost(request: HostRequest): Promise<void> {
  const endpoint = await readHostEndpoint(hostDirectory);
  if (endpoint === undefined) {
    throw new Error("The host is not running");
  }
  const connection = await HostConnection.open(endpoint);
  await connection.request(request);
  connection.close();
}

function createdTabs(): vscode.TerminalOptions[] {
  return fake.createdTerminals as vscode.TerminalOptions[];
}

function hookArgs(): string[] {
  return ["--settings", path.join(hostDirectory, "claude-settings.json")];
}

function closeFirstTab(): void {
  (window.terminals[0] as FakeTerminal).dispose();
}

function standInLaunch(): SessionLaunch {
  return { sessionId: SESSION_ID, file: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: workDir, env: {}, cols: 80, rows: 24 };
}

const META = { sessionId: SESSION_ID, title: "Old work", transcriptFile: "none" };

beforeEach(() => {
  fake.reset();
  forgetHostFailure();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-launch-"));
  hostDirectory = path.join(workDir, "host");
  cliLog = path.join(workDir, "cli.log");
  const standIn = path.join(workDir, "standIn.js");
  const posix = (file: string): string => file.replace(/\\/g, "/");
  fs.writeFileSync(standIn, STAND_IN_CLI);
  fs.mkdirSync(path.join(workDir, "bin"));
  fs.writeFileSync(path.join(workDir, ".bash_profile"), LOGIN_PROFILE);
  for (const cli of ["claude", "codex"]) {
    fs.writeFileSync(path.join(workDir, "bin", cli), `#!/bin/sh\nexec "${posix(process.execPath)}" "${posix(standIn)}" "${posix(cliLog)}" "$@"\n`);
  }
  vi.stubEnv(HOST_DIR_ENV_VAR, hostDirectory);
  vi.stubEnv("HOME", workDir);
  fake.settings.set("overseer.mobile.enabled", true);
});

afterEach(async () => {
  if (host !== undefined) {
    await askHost({ type: "shutdown" }).catch(() => undefined);
    await waitUntil(() => host?.exitCode !== null, "the host to stop");
    host = undefined;
  }
  vi.unstubAllEnvs();
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe.runIf(CAN_RUN_HOST)("with the switch on and a running host", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    hostScriptDir = path.join(HOST_PACKAGE_DIR, "node_modules", `.launch-test-${process.pid}`);
    await esbuild.build({
      entryPoints: [path.join(HOST_PACKAGE_DIR, "src", "cli.ts")],
      bundle: true,
      outfile: path.join(hostScriptDir, "cli.js"),
      external: ["node-pty"],
      platform: "node",
    });
  });
  afterAll(() => fs.rmSync(hostScriptDir, { recursive: true, force: true }));
  beforeEach(startHost);

  it("shows a session that a phone took over in a hosted tab, without taking the focus, and closes only Overseer's old tab", async () => {
    const launchPids = [10, 20];
    const oldTab = Object.assign(new FakeTerminal({ env: { OVERSEER_SESSION_ID: SESSION_ID } }), { processId: Promise.resolve(20) });
    const otherTab = Object.assign(new FakeTerminal({}), { processId: Promise.resolve(30) });
    window.terminals = [oldTab, otherTab];
    expect(await replaceTakenOverTab(SESSION_ID, "Old work", launchPids)).toBeUndefined();
    expect(window.terminals).toEqual([oldTab, otherTab]);
    await askHost({ type: "start", launch: standInLaunch() });
    const hostedTab = await replaceTakenOverTab(SESSION_ID, "Old work", launchPids);
    expect(window.terminals).toEqual([otherTab, hostedTab]);
    expect(createdTabs()[0]).toMatchObject({ name: "Old work", location: { preserveFocus: true } });
    expect(createdTabs()[0].shellArgs).toContain("tab");
    expect(await replaceTakenOverTab(SESSION_ID, "Old work", launchPids)).toBe(hostedTab);
    expect(createdTabs()).toHaveLength(1);
  });

  it("starts the CLI in the host with its command intact, and opens a tab that shows it", async () => {
    const prompt = "it's \"quoted\" $HOME `date` \\ 100% \u00e9\u{1F600}";
    const terminal = startNewSession(SESSION_ID, "My work", workDir, LOG, `${prompt}\nnext`);
    expect(findSessionTerminal(SESSION_ID)).toBe(terminal);
    const [tab] = createdTabs();
    expect(tab.shellPath).toBe(process.execPath);
    expect(tab.shellArgs).toEqual([path.join(hostScriptDir, "cli.js"), "tab", SESSION_ID]);
    await waitUntil(() => startedClis().length > 0, "the CLI to start");
    expect(startedClis()).toEqual([
      expect.objectContaining({ args: [...hookArgs(), "--session-id", SESSION_ID, "-n", "My work", `${prompt} next`], env: SESSION_ID }),
    ]);
    expect(createdTabs()).toHaveLength(1);
    expect(fake.warned).toEqual([]);
  });

  it("runs one process when a session is resumed twice, and shows it when it has no tab", async () => {
    resumeSession({ ...META, resumeCwd: workDir } as never, LOG);
    await waitUntil(() => startedClis().length > 0, "the CLI to start");
    closeFirstTab();
    resumeSession({ ...META, resumeCwd: workDir } as never, LOG);
    closeFirstTab();
    expect(await attachHostedSession(SESSION_ID, "Old work", LOG)).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(startedClis()).toEqual([expect.objectContaining({ args: expect.arrayContaining([...hookArgs(), SESSION_ID]) })]);
    expect(createdTabs().map(({ shellPath }) => shellPath)).toEqual([process.execPath, process.execPath, process.execPath]);
  });

  it("suspends a session with no tab by typing /exit, and ends one that ignores it", async () => {
    for (const title of ["polite", "stubborn"]) {
      startNewSession(SESSION_ID, title, workDir, LOG);
      await waitUntil(() => startedClis().some(({ args }) => args?.includes(title)), `${title} to start`);
      closeFirstTab();
      await suspendSession(SESSION_ID, title);
      expect(await readHostedSessions(hostDirectory)).toEqual([]);
    }
    expect(cliNotes().filter(({ typed }) => typed?.endsWith("/exit\r"))).toHaveLength(2);
    expect(fake.errors).toEqual([]);
  });

  it("types into a session that has no tab, in order", async () => {
    startNewSession(SESSION_ID, undefined, workDir, LOG);
    await waitUntil(() => startedClis().length > 0, "the CLI to start");
    closeFirstTab();
    await attachHostedSession(SESSION_ID, "Work", LOG);
    closeFirstTab();
    const keyboard = sessionKeyboard(SESSION_ID);
    expect(keyboard).toBeDefined();
    await sendSlashCommand(keyboard!, "/compact");
    await waitUntil(() => cliNotes().some(({ typed }) => typed === "\x15/compact\r"), "the command");
  });

  it("ends a session it kills, with or without a tab, and never falls back to killing a pid", async () => {
    const killUnhosted = vi.fn(async () => false);
    startNewSession(SESSION_ID, "Work", workDir, LOG);
    expect(await killSession(SESSION_ID, "Work", killUnhosted)).toBe(true);
    expect(window.terminals).toEqual([]);
    expect(await readHostedSessions(hostDirectory)).toEqual([]);
    expect(killUnhosted).not.toHaveBeenCalled();
    expect(await killSession(SESSION_ID, "Work", killUnhosted)).toBe(false);
    expect(killUnhosted).toHaveBeenCalledOnce();
  });

  it("gives a session started elsewhere one row, and leaves it removed once the user removes it", async () => {
    const registry = new Registry(new MemoryStore());
    const globalState = new MemoryStore();
    await askHost({ type: "start", launch: standInLaunch() });
    await refreshHostedSessions();
    await addRowsForHostedSessions(registry, globalState as never);
    expect(registry.pinnedSessionIds()).toEqual([SESSION_ID]);
    expect(isSessionRunningHere(SESSION_ID)).toBe(true);
    await registry.unpin(SESSION_ID);
    await addRowsForHostedSessions(registry, globalState as never);
    expect(registry.pinnedSessionIds()).toEqual([]);
  });

  it("pairs a Codex launch whose window is gone, and then runs it under its real id", async () => {
    const launchId = "codex-launch-1";
    const codexId = await chatOfAnsweredCodexLaunch(launchId);
    adoptCliTerminals([{ sessionId: codexId, kind: "codex", cwd: workDir } as never]);
    await matchTerminalsToSessions(new Map(), {});
    expect(await readHostedSessions(hostDirectory)).toEqual([expect.objectContaining({ sessionId: codexId, launchId })]);
    expect(isSessionRunningHere(codexId)).toBe(true);
  });

  const codexIdAt = (atMs: number): string => {
    const hexTime = atMs.toString(16).padStart(12, "0");
    return `${hexTime.slice(0, 8)}-${hexTime.slice(8)}-7000-8000-000000000000`;
  };

  async function hostCodexLaunch(launchId: string): Promise<void> {
    await askHost({ type: "start", launch: { ...standInLaunch(), sessionId: launchId, cli: "codex" } });
    await refreshHostedSessions();
  }

  // The clocks of two processes can differ by some milliseconds.
  async function chatOfAnsweredCodexLaunch(launchId: string): Promise<string> {
    const program = "process.stdout.write('Trust this folder? Codex can read files here. enter continue \u00b7 esc back'); setInterval(() => {}, 1000)";
    await askHost({ type: "start", launch: { ...standInLaunch(), args: ["-e", program], sessionId: launchId, cli: "codex" } });
    await waitUntil(async () => (await readHostedSessions(hostDirectory))[0].trustAskedAtMs !== undefined, "the trust question");
    await askHost({ type: "type", sessionId: launchId, data: "\r" });
    await refreshHostedSessions();
    return codexIdAt(Date.now() + 100);
  }

  it("shows the hosted program that runs a Codex chat, and starts no second one", async () => {
    const codexId = await chatOfAnsweredCodexLaunch("codex-launch-2");
    adoptCliTerminals([{ sessionId: codexId, kind: "codex", cwd: workDir } as never]);
    await followAdoptedLaunches();
    expect(await attachHostedSession(codexId, "Codex work", LOG)).toBeDefined();
    expect(createdTabs()[0].shellArgs).toEqual(expect.arrayContaining(["tab", codexId]));
    expect(await readHostedSessions(hostDirectory)).toHaveLength(1);
  });

  it("names a hosted launch that may run a chat it could not be tied to, and knows when it was answered", async () => {
    await hostCodexLaunch("codex-launch-3");
    const chat = { sessionId: codexIdAt(Date.now() + 5 * 60_000), kind: "codex", cwd: workDir };
    adoptCliTerminals([chat as never]);
    expect(unpairedLaunchesThatMayRun(chat as never)).toEqual(["codex-launch-3"]);
    expect(unpairedLaunchesThatMayRun({ ...chat, cwd: path.join(workDir, "other") } as never)).toEqual([]);
    expect(unpairedLaunchesThatMayRun({ ...chat, kind: "antigravity" } as never)).toEqual([]);
    for (const data of ["words", "\r", "2"]) {
      await askHost({ type: "type", sessionId: "codex-launch-3", data });
    }
    const [{ answeredAtMs }] = await readHostedSessions(hostDirectory);
    expect(answeredAtMs).toHaveLength(2);
    expect(Math.abs(Date.now() - answeredAtMs![1])).toBeLessThan(10_000);
  });

  it("follows a launch that another window paired first, and keeps the group and name it was given here", async () => {
    const tab = startNewCodexSession(workDir, "user:work", "Plan the week", LOG);
    await waitUntil(async () => (await readHostedSessions(hostDirectory)).length === 1, "the launch");
    const [{ launchId }] = await readHostedSessions(hostDirectory);
    const codexId = codexIdAt(Date.now());
    await askHost({ type: "rename", sessionId: launchId, newSessionId: codexId });
    await refreshHostedSessions();
    const chat = { sessionId: codexId, kind: "codex", cwd: workDir };
    expect(adoptCliTerminals([chat as never])).toEqual([{ sessionId: codexId, groupRef: "user:work", sessionName: "Plan the week" }]);
    expect(sessionIdOfTerminal(tab)).toBe(codexId);
    expect(unpairedLaunchesThatMayRun({ ...chat, sessionId: codexIdAt(Date.now() + 60_000) } as never)).toEqual([]);
    expect(adoptCliTerminals([chat as never])).toEqual([]);
  });

  it("ties a chat to a launch only once the host knows that the launch asks nothing", async () => {
    startNewCodexSession(workDir, undefined, undefined, LOG);
    const chat = { sessionId: codexIdAt(Date.now() + 1), kind: "codex", cwd: workDir } as never;
    expect(adoptCliTerminals([chat])).toEqual([]);
    expect(nextCliAdoptionRetryMs()).toBeGreaterThan(Date.now());
    await waitUntil(() => startedClis().length > 0, "the CLI to start");
    await refreshHostedSessions();
    expect(adoptCliTerminals([chat])).toEqual([]);
    expect(nextCliAdoptionRetryMs()).toBeGreaterThan(Date.now());
  });

  it("ends only the program of a Codex session, without typing into it", async () => {
    const codexId = await chatOfAnsweredCodexLaunch("codex-launch-4");
    await askHost({ type: "start", launch: standInLaunch() });
    adoptCliTerminals([{ sessionId: codexId, kind: "codex", cwd: workDir } as never]);
    expect(await endOtherCliSession(codexId, "Codex work")).toBe(true);
    expect((await readHostedSessions(hostDirectory)).map(({ sessionId }) => sessionId)).toEqual([SESSION_ID]);
    expect(await endOtherCliSession("5a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f", "Outside")).toBe(false);
    expect(await readHostedSessions(hostDirectory)).toHaveLength(1);
  });

  it("follows /clear in a session with no tab, so its old transcript can be resumed on its own", async () => {
    const clearedId = "44444444-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
    await askHost({ type: "start", launch: { ...standInLaunch(), cli: "claude" } });
    const [{ pid }] = await readHostedSessions(hostDirectory);
    const summary = await matchTerminalsToSessions(new Map([[clearedId, { sessionId: clearedId, pid } as never]]), {});
    expect(summary.sessionSwitches).toEqual([{ fromSessionId: SESSION_ID, toSessionId: clearedId }]);
    expect(isSessionRunningHere(clearedId)).toBe(true);
    expect(isSessionRunningHere(SESSION_ID)).toBe(false);
  });

  it("launches the old way when the host refuses, and says so once", async () => {
    startNewSession("11111111-0a1b-4a1b-8a1b-0a1b2c3d4e5f", undefined, workDir, LOG);
    await waitUntil(async () => (await readHostedSessions(hostDirectory)).length === 1, "the first session");
    await askHost({ type: "drain" });
    startNewSession(SESSION_ID, "My work", workDir, LOG);
    startNewSession("22222222-0a1b-4a1b-8a1b-0a1b2c3d4e5f", undefined, workDir, LOG);
    await waitUntil(() => createdTabs().length === 5, "the old-way tabs");
    expect(createdTabs().slice(3).map(({ shellPath }) => shellPath)).toEqual([LOGIN_SHELL, LOGIN_SHELL]);
    expect(createdTabs()[3].shellArgs).toEqual(["-l", "-i", "-c", `exec claude --session-id ${SESSION_ID} -n 'My work'`]);
    expect(window.terminals).toHaveLength(3);
    expect(fake.warned).toHaveLength(1);
    expect(await readHostedSessions(hostDirectory)).toHaveLength(1);
  });

  it("falls back only after the programs of a crashed host had time to end", async () => {
    await askHost({ type: "start", launch: standInLaunch() });
    host?.kill("SIGKILL");
    await waitUntil(() => host?.signalCode !== null || host?.exitCode !== null, "the crash");
    host = undefined;
    const startedAtMs = Date.now();
    expect(await startInHost(standInLaunch(), { isResume: true }, hostDirectory)).toMatchObject({ kind: "refused" });
    expect(Date.now() - startedAtMs).toBeGreaterThan(4_000);
  });
});

describe.runIf(CAN_RUN_HOST)("with the switch on and no host", () => {
  it("launches exactly the old way and says so once", () => {
    startNewSession(SESSION_ID, "My work", workDir, LOG);
    resumeSession({ ...META, sessionId: "33333333-0a1b-4a1b-8a1b-0a1b2c3d4e5f", resumeCwd: workDir } as never, LOG);
    expect(createdTabs().map(({ shellPath }) => shellPath)).toEqual([LOGIN_SHELL, LOGIN_SHELL]);
    expect(fake.warned).toHaveLength(1);
  });

  it("never launches a session again when the host took the request and then went silent", async () => {
    createHostDir(hostDirectory);
    const endpoint = newHostEndpoint(hostDirectory);
    writeHostEndpoint(hostDirectory, endpoint);
    const requests: string[] = [];
    const silentHost = net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.on("data", (chunk) => {
        for (const line of chunk.toString().trim().split("\n")) {
          const message = JSON.parse(line) as { type: string; clientNonce: string };
          requests.push(message.type);
          if (message.type === "challenge") {
            const nonces = { clientNonce: message.clientNonce, hostNonce: "host" };
            socket.write(`${JSON.stringify({ type: "proof", hostNonce: "host", proof: signInProof(endpoint.token, "host", nonces) })}\n`);
          } else if (message.type === "hello") {
            socket.write('{"type":"welcome"}\n');
          } else {
            socket.destroy();
          }
        }
      });
    });
    await new Promise<void>((resolve) => silentHost.listen(endpoint.pipePath, resolve));
    const outcome = await startInHost(standInLaunch(), { isResume: false, waitMs: 1_000 }, hostDirectory);
    silentHost.close();
    expect(outcome).toEqual({ kind: "unknown" });
    expect(requests).toContain("start");
  });
});

describe("with the switch off", () => {
  it("never looks for a host when it starts a session", () => {
    fake.settings.delete("overseer.mobile.enabled");
    if (LOGIN_SHELL !== undefined) {
      startNewSession(SESSION_ID, "My work", workDir, LOG);
      expect(createdTabs()[0].shellPath).toBe(LOGIN_SHELL);
    }
    expect(fake.warned).toEqual([]);
    expect(fs.existsSync(hostDirectory)).toBe(false);
  });
});
