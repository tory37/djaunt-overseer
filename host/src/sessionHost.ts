import { randomUUID } from "crypto";
import * as fs from "fs";
import * as net from "net";
import { DeskPresence } from "./deskPresence";
import { HostSession, SessionClient } from "./hostSession";
import { isClaudeLaunch, withPermissionHook } from "./permissionHook";
import { HeldAsk } from "./phoneAsks";
import { AskOutcome } from "./phoneProtocol";
import {
  AskContent,
  ClientMessage,
  encodeMessage,
  HostedSession,
  HostMessage,
  HostStatus,
  PairingOffer,
  LineDecoder,
  MAX_CLIENT_MESSAGE_CHARS,
  onlySnapshotFields,
  parseClientMessage,
  PROTOCOL_VERSION,
  SessionLaunch,
  GroupEdit,
  SidebarSnapshot,
  TakeOverNotice,
} from "./protocol";
import { HostRefusal } from "./hostConnection";
import { isSameProof, newNonce, signInProof } from "./signIn";

const SIGN_IN_TIMEOUT_MS = 5_000;
const MAX_SIGN_IN_CHARS = 4 * 1024;
const UNREADABLE_CLIENT_BYTES = 64 * 1024 * 1024;
const SESSION_END_TIMEOUT_MS = 10_000;
const LAST_REPLY_TIMEOUT_MS = 500;
// The waiting hook gives up on a host that stays silent for longer than a few of these.
const STILL_ASKING_MS = 750;

type SignedInMessage = Exclude<ClientMessage, { type: "hello" | "challenge" }>;

export interface PhoneAccess {
  open(): void;
  close(): Promise<void>;
  describe(): Pick<HostStatus, "phoneLink" | "phones">;
  offerPairing(): Promise<PairingOffer>;
  withdrawPairing(): void;
  revokePhone(phoneId: string): void;
  holdAsk(session: HostSession, content: AskContent): HeldAsk | undefined;
  // Logs a question that is not held, by the id phones know.
  noteAskLeft(session: HostSession, content: AskContent, reason: string): void;
  releaseAsks(session: HostSession, outcome: AskOutcome): void;
  takeOvers(): TakeOverNotice[];
  cancelTakeOver(sessionId: string): void;
  removedSessionIds(): string[];
  forgetRemoved(sessionIds: string[]): void;
  groupEdits(): GroupEdit[];
  forgetGroupEdits(editIds: string[]): void;
}

export type HostEndReason = "shutdown" | "drained" | "replaced";

export interface SessionHostOptions {
  token: string;
  helperScript: string;
  buildHash?: string;
  // The settings file for a Claude that starts in this folder. It holds the hook that lets a phone answer Claude.
  claudeSettingsFor?: (folder: string) => string;
  onFinished?: (reason: HostEndReason) => void;
  onProblem?: (message: string) => void;
  onSessionEnded?: (message: string) => void;
  // What happened to a question Claude asked. Never its content.
  onAskNote?: (message: string) => void;
  onSnapshot?: (snapshot: SidebarSnapshot, publisherPid: number) => void;
}

function alreadyRunning(sessionId: string): HostRefusal {
  return new HostRefusal(`Session ${sessionId} is already running`, "alreadyRunning");
}

class SocketClient implements SessionClient {
  size = { cols: 80, rows: 24 };
  session: HostSession | undefined;
  onClosed: () => void = () => undefined;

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

export function askKindName(content: AskContent): string {
  return content.kind === "question" ? "question" : "permission request";
}

export class SessionHost {
  private readonly sessions = new Map<string, HostSession>();
  private readonly sessionByAskKey = new Map<string, HostSession>();
  private readonly reservedIds = new Set<string>();
  private readonly desk = new DeskPresence();
  private readonly sockets = new Set<net.Socket>();
  private readonly server = net.createServer((socket) => this.accept(socket));

  private phones: PhoneAccess | undefined;
  private isDraining = false;
  private isReplacedWhenIdle = false;
  private isFinished = false;

  constructor(private readonly options: SessionHostOptions) {}

  usePhones(phones: PhoneAccess): void {
    this.phones = phones;
  }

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
    await this.phones?.close();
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
      client?.onClosed();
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
      const reason = error instanceof HostRefusal ? error.reason : undefined;
      client.send({ type: "error", requestId, message: error instanceof Error ? error.message : String(error), reason });
    }
  }

  private async handle(client: SocketClient, message: SignedInMessage): Promise<void> {
    switch (message.type) {
      case "list":
        client.send({
          type: "reply",
          requestId: message.requestId,
          sessions: this.hostedSessions(),
          takeOvers: this.phones?.takeOvers() ?? [],
          removedSessionIds: this.phones?.removedSessionIds() ?? [],
          groupEdits: this.phones?.groupEdits() ?? [],
        });
        return;
      case "status":
        client.send({ type: "reply", requestId: message.requestId, status: this.status() });
        return;
      case "start":
        await this.waitForEarlierProgram(message.launch.sessionId);
        this.requireSameProtocol(client);
        await this.startSession(message.launch);
        break;
      case "end":
        await this.endSession(message.sessionId);
        break;
      case "find":
        this.attachableSession(message.sessionId);
        break;
      case "rename":
        this.renameSession(message.sessionId, message.newSessionId);
        break;
      case "type":
        this.phones?.releaseAsks(this.sessionOf(message.sessionId), "movedToTerminal");
        this.sessionOf(message.sessionId).type(message.data);
        break;
      case "askPhone":
        await this.askPhone(client, message);
        return;
      case "frontTab":
        this.bringTabToFront(client.pid, message.tabPid);
        break;
      case "publish":
        this.options.onSnapshot?.(onlySnapshotFields(message.snapshot), client.pid);
        break;
      case "drain":
        this.isDraining = true;
        await this.phones?.close();
        break;
      case "cancelDrain":
        this.requireUnfinished();
        this.isDraining = false;
        this.phones?.open();
        break;
      case "offerPairing":
        client.send({ type: "reply", requestId: message.requestId, pairing: await this.offerPairing() });
        return;
      case "withdrawPairing":
        this.phones?.withdrawPairing();
        break;
      case "revokePhone":
        this.phones?.revokePhone(message.phoneId);
        break;
      case "cancelTakeOver":
        this.phones?.cancelTakeOver(message.sessionId);
        break;
      case "forgetRemoved":
        this.phones?.forgetRemoved(message.sessionIds);
        break;
      case "forgetGroupEdits":
        this.phones?.forgetGroupEdits(message.editIds);
        break;
      case "replaceWhenIdle":
        this.isReplacedWhenIdle = true;
        break;
      case "shutdown":
        break;
      case "attach": {
        this.requireSameProtocol(client);
        const session = this.attachableSession(message.sessionId);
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

  private async askPhone(client: SocketClient, { requestId, askKey, content }: Extract<SignedInMessage, { type: "askPhone" }>): Promise<void> {
    const session = this.sessionByAskKey.get(askKey);
    if (session !== undefined) {
      session.askCount += 1;
    }
    const isAtDesk = session !== undefined && this.isInFront(session);
    const held = session === undefined || isAtDesk || this.isDraining ? undefined : this.phones?.holdAsk(session, content);
    if (held === undefined) {
      // holdAsk logs its own reasons.
      if (session === undefined) {
        this.options.onAskNote?.(`a ${askKindName(content)} from an unknown session was left to the terminal`);
      } else if (isAtDesk || this.isDraining) {
        this.phones?.noteAskLeft(session, content, isAtDesk ? "its tab is in front" : "the host is turning off");
      }
      client.send({ type: "reply", requestId });
      return;
    }
    client.onClosed = held.withdraw;
    const heartbeat = setInterval(() => client.send({ type: "stillAsking" }), STILL_ASKING_MS);
    const decision = await held.decision;
    clearInterval(heartbeat);
    client.send({ type: "reply", requestId, decision });
  }

  private bringTabToFront(windowPid: number, tabPid: number | null): void {
    this.desk.setFrontTab(windowPid, tabPid);
    for (const session of this.sessions.values()) {
      if (tabPid !== null && session.describe()?.clientPids.includes(tabPid)) {
        this.phones?.releaseAsks(session, "movedToTerminal");
      }
    }
  }

  private offerPairing(): Promise<PairingOffer> {
    this.requireUnfinished();
    if (this.phones === undefined || this.isDraining) {
      throw new Error("Overseer Mobile is off");
    }
    return this.phones.offerPairing();
  }

  hostedSessions(): HostedSession[] {
    return [...this.sessions.values()].map((session) => session.describe()).filter((session) => session !== undefined);
  }

  // Someone has a terminal tab of VS Code in front of them.
  get isSomeoneAtDesk(): boolean {
    return this.desk.isSomeoneThere;
  }

  isInFront(session: HostSession): boolean {
    return this.desk.isAnyInFront(session.describe()?.clientPids ?? []);
  }

  private status(): HostStatus {
    return { buildHash: this.options.buildHash, sessionCount: this.sessions.size, isDraining: this.isDraining, ...this.phones?.describe() };
  }

  private finishWhenIdle(): void {
    if (this.sessions.size > 0) {
      return;
    }
    if (this.isDraining) {
      this.finish("drained");
    } else if (this.isReplacedWhenIdle && !this.isTakingOver()) {
      this.finish("replaced");
    }
  }

  private isTakingOver(): boolean {
    return (this.phones?.takeOvers() ?? []).some(({ stage }) => stage === "waiting" || stage === "running");
  }

  private finish(reason: HostEndReason): void {
    if (!this.isFinished) {
      this.isFinished = true;
      this.options.onFinished?.(reason);
    }
  }

  private requireUnfinished(): void {
    if (this.isFinished) {
      throw new HostRefusal("The host is stopping", "notStarted");
    }
  }

  private requireSameProtocol(client: SocketClient): void {
    if (client.protocolVersion !== PROTOCOL_VERSION) {
      throw new HostRefusal("The running host is from another Overseer version. It is replaced after its last session ends.", "notStarted");
    }
  }

  async startSession(launch: SessionLaunch, permit?: AbortSignal): Promise<void> {
    await this.waitForEarlierProgram(launch.sessionId);
    permit?.throwIfAborted();
    // A phone and VS Code can ask at the same moment.
    if (this.sessions.has(launch.sessionId) || this.reservedIds.has(launch.sessionId)) {
      throw alreadyRunning(launch.sessionId);
    }
    this.requireUnfinished();
    if (this.isDraining) {
      throw new HostRefusal("Overseer Mobile is off, so the host takes no new sessions", "notStarted");
    }
    if (!fs.existsSync(launch.cwd)) {
      throw new HostRefusal(`The folder ${launch.cwd} does not exist`, "notStarted");
    }
    const askKey = randomUUID();
    const settingsPath = isClaudeLaunch(launch) ? this.options.claudeSettingsFor?.(launch.cwd) : undefined;
    const hookedLaunch = settingsPath === undefined ? undefined : withPermissionHook(launch, settingsPath, askKey);
    const session = new HostSession(hookedLaunch ?? launch, this.options.helperScript, {
      onEnded: () => {
        this.sessionByAskKey.delete(askKey);
        this.phones?.releaseAsks(session, "withdrawn");
        this.forget(session);
        this.options.onSessionEnded?.(session.describeEnd());
        // The reply to an end request goes out first.
        setImmediate(() => this.finishWhenIdle());
      },
      onTerminalUsed: () => this.phones?.releaseAsks(session, "movedToTerminal"),
      onProblem: (message) => this.options.onProblem?.(`Session ${launch.sessionId}: ${message}`),
    });
    this.sessions.set(launch.sessionId, session);
    if (hookedLaunch !== undefined) {
      this.sessionByAskKey.set(askKey, session);
    }
    await session.started;
  }

  // Until release is called, nothing can start the session: its program outside the host is still ending.
  reserveSession(sessionId: string): () => void {
    this.reservedIds.add(sessionId);
    return () => this.reservedIds.delete(sessionId);
  }

  // Two programs on one transcript corrupt it, so a session starts again only once its last program is gone.
  private async waitForEarlierProgram(sessionId: string): Promise<void> {
    for (let earlier = this.sessions.get(sessionId); earlier !== undefined; earlier = this.sessions.get(sessionId)) {
      if (!earlier.isStopping) {
        throw alreadyRunning(sessionId);
      }
      await earlier.ended;
    }
  }

  async endSession(sessionId: string): Promise<void> {
    const session = this.sessionOf(sessionId);
    session.end("the computer");
    await session.ended;
  }

  renameSession(sessionId: string, newSessionId: string): void {
    const session = this.sessionOf(sessionId);
    if (this.sessions.has(newSessionId)) {
      throw new Error(`Session ${newSessionId} is already running`);
    }
    this.sessions.delete(sessionId);
    this.sessions.set(newSessionId, session);
    session.rename(newSessionId);
  }

  private forget(endedSession: HostSession): void {
    for (const [sessionId, session] of this.sessions) {
      if (session === endedSession) {
        this.sessions.delete(sessionId);
      }
    }
  }

  // VS Code reopens a tab with the id it was opened with, which /clear may have left behind.
  private attachableSession(sessionId: string): HostSession {
    const renamedSession = [...this.sessions.values()].find((session) => session.wasNamed(sessionId));
    return this.sessions.get(sessionId) ?? renamedSession ?? this.sessionOf(sessionId);
  }

  sessionOf(sessionId: string): HostSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new Error(`The host has no session ${sessionId}`);
    }
    return session;
  }
}