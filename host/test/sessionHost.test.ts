import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../src/hostConnection";
import { HostEndpoint, newHostEndpoint } from "../src/hostEndpoint";
import { encodeMessage, HostMessage, PROTOCOL_VERSION, SessionLaunch, TerminalSize } from "../src/protocol";
import { SessionHost } from "../src/sessionHost";
import { TestTerminal, waitUntil } from "./testTerminal";

const SAMPLE_PROGRAM = path.join(__dirname, "fixtures", "sampleProgram.js");
const SIZE = { cols: 100, rows: 30 };
const FLOOD_ROUNDS = 12;
const BACKLOG_CEILING_BYTES = 12 * 1024 * 1024;

let workDir: string;
let endpoint: HostEndpoint;
let host: SessionHost;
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
  host = new SessionHost(endpoint.token);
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
    await waitUntil(() => !isAlive(pid), "the process to stop");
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

  it("sizes the terminal to the client that last typed or resized", async () => {
    const control = await startSample("one");
    const sizeNow = async () => {
      const [{ cols, rows }] = await control.listSessions();
      return `${cols}x${rows}`;
    };
    const wide = await AttachedClient.attach("one", { cols: 120, rows: 40 });
    await wide.sees("120x40");
    const narrow = await AttachedClient.attach("one", { cols: 60, rows: 20 });
    expect(await sizeNow()).toBe("120x40");
    narrow.type("n");
    await narrow.sees("size 60x20");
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
  async function bytesUntilClosed(firstText: string): Promise<number> {
    const socket = net.connect(endpoint.pipePath);
    let receivedBytes = 0;
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => (receivedBytes += chunk.length));
    socket.write(firstText);
    await new Promise((resolve) => socket.on("close", resolve));
    return receivedBytes;
  }

  it("closes a client with no token, a wrong token or garbage, and tells it nothing", async () => {
    const hello = { type: "hello", protocolVersion: PROTOCOL_VERSION, clientPid: 1 } as const;
    expect(await bytesUntilClosed(encodeMessage({ ...hello, token: "wrong" }))).toBe(0);
    expect(await bytesUntilClosed('{"type":"list","requestId":1}\n')).toBe(0);
    expect(await bytesUntilClosed("garbage\n")).toBe(0);
    expect(await bytesUntilClosed("x".repeat(100_000))).toBe(0);
    await connect();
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

  it("drops output for a client that stops reading, then redraws it when it reads again", { timeout: 120_000 }, async () => {
    await startSample("one");
    const reader = await AttachedClient.attach("one");
    const stalled = await AttachedClient.attach("one");
    await stalled.sees("ready");
    stalled.connection.socket.pause();
    for (let round = 0; round < FLOOD_ROUNDS; round++) {
      reader.messages.length = 0;
      reader.type("f");
      await waitUntil(() => reader.messages.some((message) => "data" in message && message.data.includes("flood-done")), "the flood");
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
