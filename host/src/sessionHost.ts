import { createHash, timingSafeEqual } from "crypto";
import * as fs from "fs";
import * as net from "net";
import { HostSession, SessionClient } from "./hostSession";
import {
  ClientMessage,
  encodeMessage,
  HostMessage,
  LineDecoder,
  MAX_CLIENT_MESSAGE_CHARS,
  parseClientMessage,
  PROTOCOL_VERSION,
  SessionLaunch,
} from "./protocol";

const SIGN_IN_TIMEOUT_MS = 5_000;
const MAX_SIGN_IN_CHARS = 4 * 1024;
const UNREADABLE_CLIENT_BYTES = 64 * 1024 * 1024;
const SESSION_END_TIMEOUT_MS = 5_000;

type SignedInMessage = Exclude<ClientMessage, { type: "hello" }>;

function isSameToken(first: string, second: string): boolean {
  const digest = (token: string) => createHash("sha256").update(token).digest();
  return timingSafeEqual(digest(first), digest(second));
}

class SocketClient implements SessionClient {
  size = { cols: 80, rows: 24 };
  session: HostSession | undefined;

  constructor(readonly pid: number, private readonly socket: net.Socket) {}

  send(message: HostMessage): void {
    if (this.backlogBytes() > UNREADABLE_CLIENT_BYTES) {
      this.socket.destroy();
    } else if (this.socket.writable) {
      this.socket.write(encodeMessage(message));
    }
  }

  backlogBytes(): number {
    return this.socket.writableLength;
  }
}

export class SessionHost {
  private readonly sessions = new Map<string, HostSession>();
  private readonly sockets = new Set<net.Socket>();
  private readonly server = net.createServer((socket) => this.accept(socket));

  constructor(private readonly token: string, private readonly onShutdownRequest: () => void = () => undefined) {}

  listen(pipePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(pipePath, resolve);
    });
  }

  largestClientBacklogBytes(): number {
    return Math.max(0, ...[...this.sockets].map((socket) => socket.writableLength));
  }

  async close(): Promise<void> {
    this.sessions.forEach((session) => session.end());
    const deadlineMs = Date.now() + SESSION_END_TIMEOUT_MS;
    while (this.sessions.size > 0 && Date.now() < deadlineMs) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    this.sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => this.server.close(resolve));
  }

  // On Windows every local user may open the pipe for reading, so nothing is sent before the token is checked.
  private accept(socket: net.Socket): void {
    let client: SocketClient | undefined;
    let decoder = new LineDecoder(MAX_SIGN_IN_CHARS);
    const signInTimer = setTimeout(() => socket.destroy(), SIGN_IN_TIMEOUT_MS);
    this.sockets.add(socket);
    socket.setEncoding("utf8");
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clearTimeout(signInTimer);
      this.sockets.delete(socket);
      client?.session?.detach(client);
    });
    socket.on("drain", () => client?.session?.clientDrained(client));
    socket.on("data", (chunk: string) => {
      try {
        for (const line of decoder.push(chunk)) {
          if (client !== undefined) {
            this.receiveLine(client, line);
            continue;
          }
          const hello = parseClientMessage(line);
          if (hello?.type !== "hello" || hello.protocolVersion !== PROTOCOL_VERSION || !isSameToken(hello.token, this.token)) {
            socket.destroy();
            return;
          }
          clearTimeout(signInTimer);
          decoder = new LineDecoder(MAX_CLIENT_MESSAGE_CHARS);
          client = new SocketClient(hello.clientPid, socket);
          client.send({ type: "welcome" });
        }
      } catch {
        socket.destroy();
      }
    });
  }

  private receiveLine(client: SocketClient, line: string): void {
    const message = parseClientMessage(line);
    if (message === undefined || message.type === "hello") {
      client.send({ type: "error", message: "The host could not read that message" });
      return;
    }
    const requestId = "requestId" in message ? message.requestId : undefined;
    try {
      this.handle(client, message);
    } catch (error) {
      client.send({ type: "error", requestId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  private handle(client: SocketClient, message: SignedInMessage): void {
    switch (message.type) {
      case "list":
        client.send({ type: "reply", requestId: message.requestId, sessions: [...this.sessions.values()].map((session) => session.describe()) });
        return;
      case "start":
        this.start(message.launch);
        break;
      case "end":
        this.sessionOf(message.sessionId).end();
        break;
      case "shutdown":
        client.send({ type: "reply", requestId: message.requestId });
        this.onShutdownRequest();
        return;
      case "attach": {
        const session = this.sessionOf(message.sessionId);
        client.session?.detach(client);
        client.session = session;
        client.size = { cols: message.cols, rows: message.rows };
        client.send({ type: "reply", requestId: message.requestId });
        session.attach(client);
        return;
      }
      case "input":
        client.session?.receiveInput(client, message.data);
        return;
      case "resize":
        client.session?.resizeClient(client, { cols: message.cols, rows: message.rows });
        return;
    }
    client.send({ type: "reply", requestId: message.requestId });
  }

  private start(launch: SessionLaunch): void {
    if (this.sessions.has(launch.sessionId)) {
      throw new Error(`Session ${launch.sessionId} is already running`);
    }
    if (!fs.existsSync(launch.cwd)) {
      throw new Error(`The folder ${launch.cwd} does not exist`);
    }
    this.sessions.set(launch.sessionId, new HostSession(launch, () => this.sessions.delete(launch.sessionId)));
  }

  private sessionOf(sessionId: string): HostSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new Error(`The host has no session ${sessionId}`);
    }
    return session;
  }
}
