import { spawnSync } from "child_process";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostDir, HOST_DIR_ENV_VAR, HostEndpoint, newHostEndpoint, writeHostEndpoint } from "../../host/src/hostEndpoint";
import { HostedSession, HostMessage } from "../../host/src/protocol";
import { newNonce, signInProof } from "../../host/src/signIn";
import { onDidChangeHostedSessions, readHostedSessions, refreshHostedSessions } from "../../src/hostedSessions";
import {
  adoptCliTerminals,
  checkTabsAndHost,
  endOtherCliSession,
  isSessionRunningHere,
  killSession,
  matchTerminalsToSessions,
  noteEndedTerminals,
  sessionIdOfTerminal,
} from "../../src/terminals";
import * as fakeVscode from "../fakes/vscode";

interface HostTestRequest {
  type: string;
  requestId: number;
  clientNonce: string;
}

const HOSTED: HostedSession = { sessionId: "a", launchId: "a", startedAtMs: 1, cli: "codex", pid: 10, cwd: "/work", clientPids: [process.pid], cols: 80, rows: 24 };

let directory: string;
let endpoint: HostEndpoint;
let server: net.Server | undefined;

function serveFakeHost(answer: (request: HostTestRequest, socket: net.Socket) => HostMessage | undefined): Promise<void> {
  server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().trim().split("\n")) {
        const reply = answer(JSON.parse(line), socket);
        if (reply !== undefined) {
          socket.write(`${JSON.stringify(reply)}\n`);
        }
      }
    });
  });
  return new Promise((resolve) => server?.listen(endpoint.pipePath, resolve));
}

function answerAsHost(request: HostTestRequest): HostMessage {
  if (request.type === "challenge") {
    const hostNonce = newNonce();
    return { type: "proof", hostNonce, proof: signInProof(endpoint.token, "host", { clientNonce: request.clientNonce, hostNonce }) };
  }
  return request.type === "hello" ? { type: "welcome" } : { type: "reply", requestId: request.requestId, sessions: [HOSTED] };
}

beforeEach(() => {
  directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "overseer-hosted-")), "host");
  endpoint = newHostEndpoint(directory);
});

afterEach(() => {
  server?.close();
  server = undefined;
  fakeVscode.window.terminals = [];
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(path.dirname(directory), { recursive: true, force: true });
});

describe("readHostedSessions", () => {
  it("returns nothing, and opens no connection, when no host was ever installed", async () => {
    const connect = vi.spyOn(net.Socket.prototype, "connect");
    expect(await readHostedSessions(directory)).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(fs.existsSync(directory)).toBe(false);
  });

  it("returns nothing for a damaged endpoint file", async () => {
    createHostDir(directory);
    fs.writeFileSync(path.join(directory, "endpoint.json"), "{");
    expect(await readHostedSessions(directory)).toEqual([]);
  });

  it("returns nothing when the host is gone, or its pid belongs to another process", async () => {
    createHostDir(directory);
    writeHostEndpoint(directory, endpoint);
    expect(await readHostedSessions(directory)).toEqual([]);
  });

  it("gives up on a host that never answers", async () => {
    createHostDir(directory);
    writeHostEndpoint(directory, endpoint);
    await serveFakeHost(() => undefined);
    expect(await readHostedSessions(directory)).toEqual([]);
  });

  it("returns the sessions a running host reports", async () => {
    createHostDir(directory);
    writeHostEndpoint(directory, endpoint);
    await serveFakeHost(answerAsHost);
    expect(await readHostedSessions(directory)).toEqual([HOSTED]);
  });
});

describe("checkTabsAndHost", () => {
  // The host answers while a session it was asked to end is still finishing, and nothing else may change for hours after.
  it("stops counting a session that ended in the host after the last answer", async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    createHostDir(directory);
    writeHostEndpoint(directory, endpoint);
    let sessions = [HOSTED];
    await serveFakeHost((request) => (request.type === "list" ? { type: "reply", requestId: request.requestId, sessions } : answerAsHost(request)));
    expect(await refreshHostedSessions()).toBe(true);
    expect(isSessionRunningHere("a")).toBe(true);
    const changes = vi.fn();
    const listener = onDidChangeHostedSessions(changes);
    sessions = [];
    await checkTabsAndHost();
    listener.dispose();
    expect(isSessionRunningHere("a")).toBe(false);
    expect(changes).toHaveBeenCalledOnce();
  });
});

describe("refreshHostedSessions", () => {
  it("keeps the newer answer when an older one arrives after it", async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    createHostDir(directory);
    writeHostEndpoint(directory, endpoint);
    const listReplies: (() => void)[] = [];
    let sessionsNow = [HOSTED];
    await serveFakeHost((request, socket) => {
      if (request.type !== "list") {
        return answerAsHost(request);
      }
      const reply = { type: "reply" as const, requestId: request.requestId, sessions: sessionsNow };
      listReplies.push(() => socket.write(`${JSON.stringify(reply)}\n`));
      return undefined;
    });
    const older = refreshHostedSessions();
    await vi.waitFor(() => expect(listReplies).toHaveLength(1));
    sessionsNow = [];
    const newer = refreshHostedSessions();
    await vi.waitFor(() => expect(listReplies).toHaveLength(2));
    listReplies[1]();
    await newer;
    listReplies[0]();
    await older;
    expect(isSessionRunningHere("a")).toBe(false);
  });
});

describe("ending a Codex session that the host still knows by its launch id", () => {
  const launchedAtMs = Date.now() - 30_000;
  const hexTime = (launchedAtMs + 1_000).toString(16).padStart(12, "0");
  const chatId = `${hexTime.slice(0, 8)}-${hexTime.slice(8)}-7a1b-8a1b-0a1b2c3d4e5f`;
  let endedIds: string[];
  let isHostSilent: boolean;
  let isEndRefused: boolean;
  let tab: fakeVscode.FakeTerminal;

  beforeEach(async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    createHostDir(directory);
    writeHostEndpoint(directory, endpoint);
    fakeVscode.fake.reset();
    endedIds = [];
    isHostSilent = false;
    isEndRefused = false;
    const launchId = `codex-launch-${path.basename(path.dirname(directory))}`;
    const launch: HostedSession = { ...HOSTED, sessionId: launchId, launchId, startedAtMs: launchedAtMs, answeredAtMs: [], clientPids: [] };
    await serveFakeHost((request) => {
      const { type, requestId, sessionId } = request as HostTestRequest & { sessionId: string };
      if (isHostSilent) {
        return undefined;
      }
      if (type === "list") {
        return { type: "reply", requestId, sessions: endedIds.includes(launchId) ? [] : [launch] };
      }
      if (type === "rename" || (type === "end" && isEndRefused)) {
        return { type: "error", requestId, message: "The host refused." };
      }
      if (type === "end") {
        endedIds.push(sessionId);
      }
      return answerAsHost(request);
    });
    tab = new fakeVscode.FakeTerminal({ env: { OVERSEER_SESSION_ID: launchId, OVERSEER_CLI: "codex", [HOST_DIR_ENV_VAR]: directory } });
    fakeVscode.window.terminals = [tab];
    await refreshHostedSessions();
    adoptCliTerminals([{ sessionId: chatId, kind: "codex", cwd: "/work" } as never]);
    expect(sessionIdOfTerminal(tab as never)).toBe(chatId);
  });

  it("ends its program, with or without a tab", async () => {
    tab.dispose();
    expect(isSessionRunningHere(chatId)).toBe(true);
    expect(await endOtherCliSession(chatId, "Codex work")).toBe(true);
    expect(endedIds).toEqual([expect.stringContaining("codex-launch-")]);
  });

  it("says so and keeps the tab when the host does not end it", async () => {
    isEndRefused = true;
    expect(await endOtherCliSession(chatId, "Codex work")).toBe(false);
    expect(fakeVscode.fake.errors).toEqual([expect.stringContaining("may still be running")]);
    expect(fakeVscode.window.terminals).toEqual([tab]);
  });

  it("never takes a closed viewer for an ended program while the host is silent", async () => {
    endedIds.push(`codex-launch-${path.basename(path.dirname(directory))}`);
    await refreshHostedSessions();
    isHostSilent = true;
    expect(await endOtherCliSession(chatId, "Codex work")).toBe(false);
    expect(fakeVscode.fake.errors).toEqual([expect.stringContaining("may still be running")]);
    expect(fakeVscode.window.terminals).toEqual([tab]);
  });
});

describe("matchTerminalsToSessions", () => {
  const tab = { processId: Promise.resolve(process.pid), creationOptions: {} };

  it("changes nothing for a tab when there is no host", async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    const tabWithoutHost = { ...tab };
    fakeVscode.window.terminals = [tabWithoutHost];
    expect(await matchTerminalsToSessions(new Map(), {})).toEqual({ adoptedAny: false, releasedAny: false, sessionSwitches: [] });
    expect(sessionIdOfTerminal(tabWithoutHost as never)).toBeUndefined();
  });

  it("no longer counts a tab as its session's once the program in it ended", async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    const ended = spawnSync(process.execPath, ["-e", ""]);
    fakeVscode.window.terminals = [{ processId: Promise.resolve(ended.pid), creationOptions: { env: { OVERSEER_SESSION_ID: "a" } } }];
    expect(isSessionRunningHere("a")).toBe(true);
    expect(await noteEndedTerminals()).toBe(true);
    expect(isSessionRunningHere("a")).toBe(false);
    expect(await noteEndedTerminals()).toBe(false);
  });

  it("counts a tab again once its program was relaunched, and isn't held up by a tab that never started", async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    const ended = spawnSync(process.execPath, ["-e", ""]);
    const neverStarted = { processId: new Promise(() => undefined), creationOptions: {} };
    const tab = { processId: Promise.resolve(ended.pid), creationOptions: { env: { OVERSEER_SESSION_ID: "a" } } };
    fakeVscode.window.terminals = [neverStarted, tab];
    expect(await noteEndedTerminals()).toBe(true);
    expect(isSessionRunningHere("a")).toBe(false);
    tab.processId = Promise.resolve(process.pid);
    expect(await noteEndedTerminals()).toBe(true);
    expect(isSessionRunningHere("a")).toBe(true);
  });

  it("closes a session's ended tab when the session is killed, and no other tab", async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    const ended = spawnSync(process.execPath, ["-e", ""]);
    const tabOf = (sessionId: string, pid: number) => ({ processId: Promise.resolve(pid), creationOptions: { env: { OVERSEER_SESSION_ID: sessionId } }, dispose: vi.fn() });
    const [endedTab, runningTab] = [tabOf("a", ended.pid), tabOf("b", process.pid)];
    fakeVscode.window.terminals = [endedTab, runningTab];
    await noteEndedTerminals();
    expect(await killSession("a", "Work", async () => true)).toBe(true);
    expect(endedTab.dispose).toHaveBeenCalledOnce();
    expect(runningTab.dispose).not.toHaveBeenCalled();
  });

  it("gives a revived Codex tab its session back, and never switches a tab that still has its env", async () => {
    vi.stubEnv(HOST_DIR_ENV_VAR, directory);
    createHostDir(directory);
    writeHostEndpoint(directory, endpoint);
    await serveFakeHost(answerAsHost);
    const revivedTab = { ...tab };
    const launchedTab = { ...tab, creationOptions: { env: { OVERSEER_SESSION_ID: "codex-launch-1" } } };
    fakeVscode.window.terminals = [revivedTab, launchedTab];
    expect(await matchTerminalsToSessions(new Map(), {})).toEqual({ adoptedAny: true, releasedAny: false, sessionSwitches: [] });
    expect(sessionIdOfTerminal(revivedTab as never)).toBe("a");
    expect(sessionIdOfTerminal(launchedTab as never)).toBe("codex-launch-1");
  });
});
