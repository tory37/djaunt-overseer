import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection, HostRefusal } from "../src/hostConnection";
import { HostEndpoint, newHostEndpoint } from "../src/hostEndpoint";
import { encodeMessage, HostMessage, PROTOCOL_VERSION, SessionLaunch, SidebarSnapshot, TerminalSize } from "../src/protocol";
import { HostEndReason, SessionHost } from "../src/sessionHost";
import { newNonce, signInProof } from "../src/signIn";
import { TestTerminal, waitUntil } from "./testTerminal";

const SAMPLE_PROGRAM = path.join(__dirname, "fixtures", "sampleProgram.js");
const HELPER_SCRIPT = path.join(__dirname, "..", "dist", "host", "src", "cli.js");
const SIZE = { cols: 100, rows: 30 };
const FLOOD_ROUNDS = 12;
// A round takes 3 seconds on a quiet computer and has taken 20 on a busy one.
const FLOOD_LIMIT_MS = 60_000;
const BACKLOG_CEILING_BYTES = 12 * 1024 * 1024;

let workDir: string;
let endpoint: HostEndpoint;
let host: SessionHost;
let endReasons: HostEndReason[];
let savedSnapshots: SidebarSnapshot[];
const openConnections: HostConnection[] = [];

async function connect(clientPid?: number): Promise<HostConnection> {
  const connection = await HostConnection.open(endpoint, clientPid);
  openConnections.push(connection);
  return connection;
}

class AttachedClient {
  readonly messages: HostMessage[] = [];
  readonly terminal: TestTerminal;

  private constructor(readonly connection: HostConnection, size: TerminalSize) {
    this.terminal = new TestTerminal(size);
    connection.onMessage = (message) => {
      this.messages.push(message);
      if (message.type === "screen" || message.type === "output") {
        void this.terminal.write(message.data);
      }
    };
  }

  static async attach(sessionId: string, size: TerminalSize = SIZE, clientPid?: number): Promise<AttachedClient> {
    const client = new AttachedClient(await connect(clientPid), size);
    await client.connection.request({ type: "attach", sessionId, ...size });
    return client;
  }

  type(data: string): void {
    this.connection.send({ type: "input", data });
  }

  sees(text: string): Promise<void> {
    return this.terminal.sees(text);
  }

  get exitCode(): number | undefined {
    const exit = this.messages.find((message) => message.type === "exit");
    return exit?.type === "exit" ? exit.exitCode : undefined;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sampleLaunch(sessionId: string, changes: Partial<SessionLaunch> = {}): SessionLaunch {
  return {
    sessionId,
    file: process.execPath,
    args: [SAMPLE_PROGRAM],
    cwd: workDir,
    env: { SAMPLE_VAR: "from-env" },
    ...SIZE,
    ...changes,
  };
}

async function startSample(sessionId: string, changes: Partial<SessionLaunch> = {}): Promise<HostConnection> {
  const control = await connect();
  await control.request({ type: "start", launch: sampleLaunch(sessionId, changes) });
  return control;
}

beforeEach(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-host-"));
  endpoint = newHostEndpoint(workDir);
  endReasons = [];
  savedSnapshots = [];
  host = new SessionHost({
    token: endpoint.token,
    helperScript: HELPER_SCRIPT,
    onFinished: (reason) => endReasons.push(reason),
    onSnapshot: (snapshot) => savedSnapshots.push(snapshot),
  });
  await host.listen(endpoint.pipePath);
});

afterEach(async () => {
  openConnections.splice(0).forEach((connection) => connection.close());
  await host.close();
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe("sessions", () => {
  it("starts a command with its folder, env and size, and lists it", async () => {
    const control = await startSample("one", { cli: "codex" });
    const client = await AttachedClient.attach("one", SIZE, 4321);
    await client.sees("ready 100x30 from-env");
    expect((await client.terminal.lines()).join("")).toContain(path.basename(workDir));
    const [session] = await control.listSessions();
    expect(session).toMatchObject({ sessionId: "one", cli: "codex", cwd: workDir, clientPids: [4321], ...SIZE });
    expect(isAlive(session.pid)).toBe(true);
  });

  it("reports the exit code after the last output, then forgets the session", async () => {
    const control = await startSample("one");
    const client = await AttachedClient.attach("one");
    await client.sees("ready");
    client.type("q");
    await waitUntil(() => client.exitCode !== undefined, "exit");
    expect(client.exitCode).toBe(7);
    expect(await client.terminal.text()).toContain("bye");
    expect(await control.listSessions()).toEqual([]);
  });

  it("ends a session and its process on request", async () => {
    const control = await startSample("one");
    const client = await AttachedClient.attach("one");
    await client.sees("ready");
    const [{ pid }] = await control.listSessions();
    await control.request({ type: "end", sessionId: "one" });
    await waitUntil(() => client.exitCode !== undefined, "exit");
    expect(client.exitCode).toBe(0);
    await waitUntil(() => !isAlive(pid), "the process to stop");
  });

  it("ends a program that is still starting", async () => {
    const control = await startSample("one");
    const [{ pid }] = await control.listSessions();
    await control.request({ type: "end", sessionId: "one" });
    await waitUntil(async () => (await control.status()).sessionCount === 0, "the session to end");
    expect(isAlive(pid)).toBe(false);
  });

  it("refuses a duplicate id, an unknown session, a missing folder and a missing program, and keeps running", async () => {
    const control = await startSample("one");
    const missingDir = path.join(workDir, "gone");
    await expect(control.request({ type: "start", launch: sampleLaunch("one") })).rejects.toThrow(/already/);
    await expect(control.request({ type: "attach", sessionId: "two", ...SIZE })).rejects.toThrow(/two/);
    await expect(control.request({ type: "end", sessionId: "two" })).rejects.toThrow(/two/);
    await expect(control.request({ type: "start", launch: sampleLaunch("three", { cwd: missingDir }) })).rejects.toThrow(/gone/);
    await expect(control.request({ type: "start", launch: sampleLaunch("four", { file: "no-such-program" }) })).rejects.toThrow();
    expect((await control.listSessions()).map((session) => session.sessionId)).toEqual(["one"]);
  });
});

describe("one process per session", () => {
  function refusalOf(request: Promise<unknown>): Promise<HostRefusal> {
    return request.then(
      () => {
        throw new Error("The host did not refuse");
      },
      (error: HostRefusal) => error,
    );
  }

  it("starts one program when two windows start the same session at once", async () => {
    const windows = await Promise.all([connect(), connect()]);
    const results = await Promise.allSettled(windows.map((window) => window.request({ type: "start", launch: sampleLaunch("one") })));
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = results.find((result) => result.status === "rejected");
    expect(refused?.reason).toMatchObject({ reason: "alreadyRunning" });
    expect(await windows[0].listSessions()).toHaveLength(1);
  });

  it("starts a session again only after its ending program is gone", async () => {
    const control = await startSample("one");
    const [{ pid }] = await control.listSessions();
    const ending = control.request({ type: "end", sessionId: "one" });
    await control.request({ type: "start", launch: sampleLaunch("one") });
    expect(isAlive(pid)).toBe(false);
    await ending;
    const [restarted] = await control.listSessions();
    expect(restarted.pid).not.toBe(pid);
  });

  it("answers an end request once the program is gone", async () => {
    const control = await startSample("one");
    const [{ pid }] = await control.listSessions();
    await control.request({ type: "end", sessionId: "one" });
    expect(isAlive(pid)).toBe(false);
    expect(await control.listSessions()).toEqual([]);
  });

  it("marks a refusal that started nothing, so the caller may launch another way", async () => {
    const control = await startSample("one");
    expect(await refusalOf(control.request({ type: "start", launch: sampleLaunch("two", { file: "no-such-program" }) }))).toMatchObject({ reason: "notStarted" });
    await control.request({ type: "drain" });
    expect(await refusalOf(control.request({ type: "start", launch: sampleLaunch("two") }))).toMatchObject({ reason: "notStarted" });
    expect(await refusalOf(control.request({ type: "start", launch: sampleLaunch("one") }))).toMatchObject({ reason: "alreadyRunning" });
  });

  it("follows a session to its new id, so the old one can start on its own", async () => {
    const control = await startSample("old");
    await control.request({ type: "rename", sessionId: "old", newSessionId: "new" });
    expect(await control.listSessions()).toEqual([expect.objectContaining({ sessionId: "new", launchId: "old" })]);
    const reopenedTab = await AttachedClient.attach("old");
    await reopenedTab.sees("ready");
    await expect(control.request({ type: "end", sessionId: "old" })).rejects.toThrow(/no session old/);
    expect(await refusalOf(control.request({ type: "start", launch: sampleLaunch("new") }))).toMatchObject({ reason: "alreadyRunning" });
    await control.request({ type: "start", launch: sampleLaunch("old") });
    await expect(control.request({ type: "rename", sessionId: "old", newSessionId: "new" })).rejects.toThrow(/already/);
    await control.request({ type: "end", sessionId: "new" });
    expect((await control.listSessions()).map(({ sessionId }) => sessionId)).toEqual(["old"]);
  });
});

describe("a program's arguments and env", () => {
  it("reach it unchanged", async () => {
    const awkwardText = "it's \"quoted\" $HOME `tick` \\ 100% \u00e9\u{1F600}\nsecond line";
    await startSample("one", { args: ["-e", "console.log(JSON.stringify(process.argv[1])); setInterval(() => {}, 1000)", awkwardText] });
    const client = await AttachedClient.attach("one", { cols: 200, rows: 30 });
    await client.sees(JSON.stringify(awkwardText));
  });

  it.runIf(process.platform === "win32")("replace the host's own value whatever its case", async () => {
    const args = ["-e", "console.log('path=' + process.env.PATH); setInterval(() => {}, 1000)"];
    await startSample("one", { args, env: { pAtH: "C:\\only-this" } });
    const client = await AttachedClient.attach("one");
    await client.sees("path=C:\\only-this");
  });
});

describe("typing without attaching", () => {
  it("reaches the program and leaves its size alone", async () => {
    const control = await startSample("one");
    const client = await AttachedClient.attach("one");
    await client.sees("ready");
    await control.request({ type: "type", sessionId: "one", data: "/exit" });
    await client.sees('got "/exit"');
    expect((await control.listSessions())[0]).toMatchObject(SIZE);
    await expect(control.request({ type: "type", sessionId: "two", data: "x" })).rejects.toThrow(/two/);
  });
});

describe("the sidebar snapshot", () => {
  it("keeps groups, titles and statuses, and drops everything else", async () => {
    const control = await connect();
    const snapshot: SidebarSnapshot = {
      groups: [{ title: "Work", sessionIds: ["one"] }],
      sessions: [{ sessionId: "one", title: "Fix login", state: "working", status: "Blocked" }],
    };
    const withExtras = { ...snapshot, secret: 1, sessions: [{ ...snapshot.sessions[0], cwd: "C:\\secret" }] };
    await control.request({ type: "publish", snapshot: withExtras });
    expect(savedSnapshots).toEqual([snapshot]);
    const broken = { groups: [], sessions: [{ sessionId: 1 }] } as unknown as SidebarSnapshot;
    control.send({ type: "publish", requestId: 99, snapshot: broken });
    await control.status();
    expect(savedSnapshots).toHaveLength(1);
  });
});
describe("several clients", () => {
  it("shows both clients the same screen, whichever types", async () => {
    await startSample("one");
    const first = await AttachedClient.attach("one");
    const second = await AttachedClient.attach("one");
    await first.sees("ready");
    first.type("hello");
    await second.sees('got "hello"');
    second.type("there");
    await first.sees('got "there"');
    await second.sees('got "there"');
    expect(await second.terminal.lines()).toEqual(await first.terminal.lines());
  });

  it("gives a client that joins during output every line once, in order", async () => {
    await startSample("one");
    const first = await AttachedClient.attach("one");
    await first.sees("ready");
    first.type("c");
    await first.sees("tick 5");
    const joiners = await Promise.all(Array.from({ length: 8 }, () => AttachedClient.attach("one")));
    const expectedTicks = Array.from({ length: 200 }, (_, tick) => `tick ${tick}`);
    for (const client of [first, ...joiners]) {
      await client.sees("tick 199");
      expect((await client.terminal.lines()).filter((line) => line.startsWith("tick"))).toEqual(expectedTicks);
    }
  });

  it("keeps the session when every client is killed, and a new one gets the screen back", async () => {
    const control = await startSample("one");
    const first = await AttachedClient.attach("one");
    await first.sees("ready");
    first.type("remember me");
    await first.sees("remember me");
    first.connection.socket.destroy();
    await waitUntil(async () => (await control.listSessions())[0].clientPids.length === 0, "the client to leave");
    const second = await AttachedClient.attach("one");
    await second.sees('got "remember me"');
  });

  it("sizes the terminal to the client that last attached, typed or resized", async () => {
    const control = await startSample("one");
    const sizeNow = async () => {
      const [{ cols, rows }] = await control.listSessions();
      return `${cols}x${rows}`;
    };
    const wide = await AttachedClient.attach("one", { cols: 120, rows: 40 });
    await wide.sees("120x40");
    const narrow = await AttachedClient.attach("one", { cols: 60, rows: 20 });
    await narrow.sees("size 60x20");
    expect(await sizeNow()).toBe("60x20");
    wide.type("\x1b[?61;4c\x1b[I");
    await wide.connection.listSessions();
    expect(await sizeNow()).toBe("60x20");
    wide.type("w");
    await wide.sees('got "w"');
    expect(await sizeNow()).toBe("120x40");
    narrow.terminal.resize({ cols: 70, rows: 22 });
    narrow.connection.send({ type: "resize", cols: 70, rows: 22 });
    await narrow.sees("size 70x22");
    narrow.connection.close();
    await waitUntil(async () => (await sizeNow()) === "120x40", "the remaining client's size");
  });
});

describe("bad and slow clients", () => {
  async function messagesUntilClosed(firstText: string, onMessage: (socket: net.Socket) => void = () => undefined): Promise<string[]> {
    const socket = net.connect(endpoint.pipePath);
    const messageTypes: string[] = [];
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      messageTypes.push(...chunk.toString().trim().split("\n").map((line) => (JSON.parse(line) as HostMessage).type));
      onMessage(socket);
    });
    socket.write(firstText);
    await new Promise((resolve) => socket.on("close", resolve));
    return messageTypes;
  }

  it("closes a client with no proof, a wrong proof or garbage, and lets it do nothing", async () => {
    const challenge = encodeMessage({ type: "challenge", clientNonce: newNonce() });
    const wrongHello = encodeMessage({ type: "hello", proof: "wrong", protocolVersion: PROTOCOL_VERSION, clientPid: 1 });
    expect(await messagesUntilClosed(wrongHello)).toEqual([]);
    expect(await messagesUntilClosed('{"type":"list","requestId":1}\n')).toEqual([]);
    expect(await messagesUntilClosed("garbage\n")).toEqual([]);
    expect(await messagesUntilClosed("x".repeat(100_000))).toEqual([]);
    expect(await messagesUntilClosed(challenge, (socket) => socket.write(wrongHello))).toEqual(["proof"]);
    expect(await messagesUntilClosed(challenge, (socket) => socket.write('{"type":"list","requestId":1}\n'))).toEqual(["proof"]);
    await connect();
  });

  it("does not accept the host's own proof as a client's", () => {
    const nonces = { clientNonce: newNonce(), hostNonce: newNonce() };
    expect(signInProof("token", "host", nonces)).not.toBe(signInProof("token", "client", nonces));
  });
  it("survives bad messages from a signed-in client", async () => {
    const control = await startSample("one");
    const client = await AttachedClient.attach("one");
    await client.sees("ready");
    client.connection.socket.write('garbage\n{}\n[]\nnull\n{"type":"resize","cols":-1,"rows":0}\n');
    await waitUntil(() => client.messages.some((message) => message.type === "error"), "an error");
    client.type("still here");
    await client.sees("still here");
    const endlessClient = await connect();
    endlessClient.socket.write("y".repeat(3 * 1024 * 1024));
    await waitUntil(() => endlessClient.socket.destroyed, "the endless message to be cut off");
    expect(await control.listSessions()).toHaveLength(1);
  });

  it("drops output for a client that stops reading, then redraws it when it reads again", { timeout: 300_000 }, async () => {
    await startSample("one");
    const reader = await AttachedClient.attach("one");
    const stalled = await AttachedClient.attach("one");
    await stalled.sees("ready");
    stalled.connection.socket.pause();
    for (let round = 0; round < FLOOD_ROUNDS; round++) {
      reader.messages.length = 0;
      reader.type("f");
      // The end mark can arrive split over two messages.
      const received = () => reader.messages.map((message) => ("data" in message ? message.data : "")).join("");
      await waitUntil(() => received().includes("flood-done"), "the flood", FLOOD_LIMIT_MS);
    }
    expect(host.largestClientBacklogBytes()).toBeGreaterThan(0);
    expect(host.largestClientBacklogBytes()).toBeLessThan(BACKLOG_CEILING_BYTES);
    stalled.connection.socket.resume();
    reader.type("after");
    await stalled.sees('got "after"');
    await reader.sees('got "after"');
    expect((await stalled.terminal.lines()).slice(-5)).toEqual((await reader.terminal.lines()).slice(-5));
    expect(stalled.messages.filter((message) => message.type === "screen").length).toBeGreaterThan(1);
  });
});

describe("an impostor on the host's pipe", () => {
  it.each([
    ["answers with a wrong proof", '{"type":"proof","proof":"00","hostNonce":"00"}\n'],
    ["skips the proof", '{"type":"nonsense"}\n'],
  ])("never gets the token when it %s", async (_name, answer) => {
    const impostorEndpoint = newHostEndpoint(workDir);
    let received = "";
    const impostor = net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.on("data", (chunk) => {
        received += chunk.toString();
        socket.write(answer);
      });
    });
    await new Promise<void>((resolve) => impostor.listen(impostorEndpoint.pipePath, resolve));
    await expect(HostConnection.open(impostorEndpoint, 1, 500)).rejects.toThrow();
    impostor.close();
    expect(received).toContain("challenge");
    expect(received).not.toContain(impostorEndpoint.token);
    expect(received).not.toContain("hello");
  });
});

describe("turning off and replacing", () => {
  it("keeps running sessions while draining, refuses new ones, and finishes after the last", async () => {
    const control = await startSample("one");
    await control.request({ type: "drain" });
    expect(await control.status()).toMatchObject({ isDraining: true, sessionCount: 1 });
    await expect(control.request({ type: "start", launch: sampleLaunch("two") })).rejects.toThrow(/off/);
    const client = await AttachedClient.attach("one");
    await client.sees("ready");
    expect(endReasons).toEqual([]);
    client.type("q");
    await waitUntil(() => endReasons.length > 0, "the host to finish");
    expect(endReasons).toEqual(["drained"]);
    await expect(control.request({ type: "cancelDrain" })).rejects.toThrow(/stopping/);
  });

  it("takes sessions again after the drain is cancelled, and keeps the running one", async () => {
    const control = await startSample("one");
    await control.request({ type: "drain" });
    await control.request({ type: "cancelDrain" });
    await control.request({ type: "start", launch: sampleLaunch("two") });
    expect((await control.listSessions()).map((session) => session.sessionId)).toEqual(["one", "two"]);
    await control.request({ type: "end", sessionId: "one" });
    await control.request({ type: "end", sessionId: "two" });
    await waitUntil(async () => (await control.status()).sessionCount === 0, "the sessions to end");
    expect(endReasons).toEqual([]);
  });

  it("finishes at once when drained with no sessions", async () => {
    const control = await connect();
    await control.request({ type: "drain" });
    expect(endReasons).toEqual(["drained"]);
  });

  it("takes new sessions until it is idle when a newer host waits", async () => {
    const control = await startSample("one");
    await control.request({ type: "replaceWhenIdle" });
    await control.request({ type: "start", launch: sampleLaunch("two") });
    await control.request({ type: "end", sessionId: "one" });
    await waitUntil(async () => (await control.status()).sessionCount === 1, "the first session to end");
    expect(endReasons).toEqual([]);
    await control.request({ type: "end", sessionId: "two" });
    await waitUntil(() => endReasons.length > 0, "the host to finish");
    expect(endReasons).toEqual(["replaced"]);
  });
});