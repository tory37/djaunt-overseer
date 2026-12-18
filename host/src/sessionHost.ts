import * as fs from "fs";
import * as net from "net";
import { HostSession, SessionClient } from "./hostSession";
import {
  ClientMessage,
  encodeMessage,
  HostedSession,
  HostMessage,
  HostStatus,
  LineDecoder,
  MAX_CLIENT_MESSAGE_CHARS,
  parseClientMessage,
  PROTOCOL_VERSION,
  SessionLaunch,
} from "./protocol";
import { isSameProof, newNonce, signInProof } from "./signIn";

const SIGN_IN_TIMEOUT_MS = 5_000;
const MAX_SIGN_IN_CHARS = 4 * 1024;
const UNREADABLE_CLIENT_BYTES = 64 * 1024 * 1024;
const SESSION_END_TIMEOUT_MS = 10_000;
const LAST_REPLY_TIMEOUT_MS = 500;

type SignedInMessage = Exclude<ClientMessage, { type: "hello" | "challenge" }>;

export type HostEndReason = "shutdown" | "drained" | "replaced";

export interface SessionHostOptions {
  token: string;
  helperScript: string;
  buildHash?: string;
  onFinished?: (reason: HostEndReason) => void;
  onProblem?: (message: string) => void;
}

class SocketClient implements SessionClient {
  size = { cols: 80, rows: 24 };
  session: HostSession | undefined;

  constructor(readonly pid: number, readonly protocolVersion: number, private readonly socket: net.Socket) {}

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

  private isDraining = false;
  private isReplacedWhenIdle = false;
  private isFinished = false;

  constructor(private readonly options: SessionHostOptions) {}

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
    this.isFinished = true;
    this.sessions.forEach((session) => session.end());
    const deadlineMs = Date.now() + SESSION_END_TIMEOUT_MS;
    while (this.sessions.size > 0 && Date.now() < deadlineMs) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    this.sockets.forEach((socket) => {
      socket.destroySoon();
      setTimeout(() => socket.destroy(), LAST_REPLY_TIMEOUT_MS);
    });
    await new Promise((resolve) => this.server.close(resolve));
  }

  // On Windows every local user may open the pipe, so a stranger gets nothing but a proof it can't use.
  private accept(socket: net.Socket): void {
    let client: SocketClient | undefined;
    let expectedProof: string | undefined;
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
    const answerChallenge = (clientNonce: string): void => {
      const nonces = { clientNonce, hostNonce: newNonce() };
      expectedProof = signInProof(this.options.token, "client", nonces);
      const proof = signInProof(this.options.token, "host", nonces);
      socket.write(encodeMessage({ type: "proof", proof, hostNonce: nonces.hostNonce }));
    };
    const receiveSignInLine = (line: string): void => {
      const message = parseClientMessage(line);
      if (message?.type === "challenge" && expectedProof === undefined) {
        answerChallenge(message.clientNonce);
      } else if (message?.type === "hello" && expectedProof !== undefined && isSameProof(message.proof, expectedProof)) {
        clearTimeout(signInTimer);
        decoder = new LineDecoder(MAX_CLIENT_MESSAGE_CHARS);
        client = new SocketClient(message.clientPid, message.protocolVersion, socket);
        client.send({ type: "welcome" });
      } else {
        throw new Error("The client did not sign in");
      }
    };
    socket.on("data", (chunk: string) => {
      try {
        for (const line of decoder.push(chunk)) {
          if (client === undefined) {
            receiveSignInLine(line);
          } else {
            void this.receiveLine(client, line);
          }
        }
      } catch {
        socket.destroy();
      }
    });
  }

  private async receiveLine(client: SocketClient, line: string): Promise<void> {
    const message = parseClientMessage(line);
    if (message === undefined || message.type === "hello" || message.type === "challenge") {
      client.send({ type: "error", message: "The host could not read that message" });
      return;
    }
    const requestId = "requestId" in message ? message.requestId : undefined;
    try {
      await this.handle(client, message);
    } catch (error) {
      client.send({ type: "error", requestId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  private async handle(client: SocketClient, message: SignedInMessage): Promise<void> {
    switch (message.type) {
      case "list":
        client.send({ type: "reply", requestId: message.requestId, sessions: this.describeSessions() });
        return;
      case "status":
        client.send({ type: "reply", requestId: message.requestId, status: this.status() });
        return;
      case "start":
        this.requireSameProtocol(client);
        await this.start(message.launch);
        break;
      case "end":
        this.sessionOf(message.sessionId).end();
        break;
      case "drain":
        this.drain();
        break;
      case "cancelDrain":
        this.requireUnfinished();
        this.isDraining = false;
        break;
      case "replaceWhenIdle":
        this.isReplacedWhenIdle = true;
        break;
      case "shutdown":
        break;
      case "attach": {
        this.requireSameProtocol(client);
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
    if (message.type === "shutdown") {
      this.finish("shutdown");
    } else {
      this.finishWhenIdle();
    }
  }

  private describeSessions(): HostedSession[] {
    return [...this.sessions.values()].map((session) => session.describe()).filter((session) => session !== undefined);
  }

  private status(): HostStatus {
    return { buildHash: this.options.buildHash, sessionCount: this.sessions.size, isDraining: this.isDraining };
  }

  private drain(): void {
    this.isDraining = true;
    // Phase 4 disconnects and refuses phones here, so Off cuts them off at once.
  }

  private finishWhenIdle(): void {
    if (this.sessions.size > 0) {
      return;
    }
    if (this.isDraining) {
      this.finish("drained");
    } else if (this.isReplacedWhenIdle) {
      this.finish("replaced");
    }
  }

  private finish(reason: HostEndReason): void {
    if (!this.isFinished) {
      this.isFinished = true;
      this.options.onFinished?.(reason);
    }
  }

  private requireUnfinished(): void {
    if (this.isFinished) {
      throw new Error("The host is stopping");
    }
  }

  private requireSameProtocol(client: SocketClient): void {
    if (client.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error("The running host is from another Overseer version. It is replaced after its last session ends.");
    }
  }

  private async start(launch: SessionLaunch): Promise<void> {
    this.requireUnfinished();
    if (this.isDraining) {
      throw new Error("Overseer Mobile is off, so the host takes no new sessions");
    }
    if (this.sessions.has(launch.sessionId)) {
      throw new Error(`Session ${launch.sessionId} is already running`);
    }
    if (!fs.existsSync(launch.cwd)) {
      throw new Error(`The folder ${launch.cwd} does not exist`);
    }
    const session = new HostSession(launch, this.options.helperScript, {
      onEnded: () => {
        this.sessions.delete(launch.sessionId);
        this.finishWhenIdle();
      },
      onProblem: (message) => this.options.onProblem?.(`Session ${launch.sessionId}: ${message}`),
    });
    this.sessions.set(launch.sessionId, session);
    await session.started;
  }

  private sessionOf(sessionId: string): HostSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new Error(`The host has no session ${sessionId}`);
    }
    return session;
  }
}