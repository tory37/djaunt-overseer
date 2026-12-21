import { WebSocket } from "ws";
import { ChatFollower, FileFinder, isCursor, Transcript } from "./chatReader";
import { HostSession, SessionClient } from "./hostSession";
import { CHAT_START_CURSOR, LiveEvent, LiveRequest, parsePhoneObject, PhoneError, PhoneErrorCode } from "./phoneProtocol";
import { HostMessage, isSessionId, isSize } from "./protocol";
import { TokenBucket } from "./tokenBucket";

const CHAT_POLL_MS = 400;
const PING_EVERY_MS = 20_000;
const MAX_BACKLOG_BYTES = 16 * 1024 * 1024;
const CHAT_BACKLOG_LIMIT_BYTES = 1024 * 1024;
const MESSAGE_BURST = 300;
const MESSAGES_PER_SECOND = 100;
const TOO_MANY_MESSAGES_CLOSE_CODE = 1008;

export interface LiveAccess {
  transcriptOf: (sessionId: string) => Promise<Transcript | undefined>;
  filesOf: (sessionId: string) => Promise<FileFinder>;
  hostSessionOf: (sessionId: string) => HostSession;
  markSeen: (sessionId: string) => void;
  logFailure: (error: unknown) => void;
}

function badRequest(): PhoneError {
  return new PhoneError("badRequest", "The host could not read that message");
}

function parseLiveRequest(text: string): LiveRequest {
  const message = parsePhoneObject(text);
  const isReadable = ((): boolean => {
    switch (message.type) {
      case "watchChat":
        return isSessionId(message.sessionId) && typeof message.after === "string" && (message.after === CHAT_START_CURSOR || isCursor(message.after));
      case "attach":
        return isSessionId(message.sessionId) && isSize(message);
      case "resize":
        return isSize(message);
      case "input":
        return typeof message.data === "string";
      case "unwatchChat":
      case "detach":
        return true;
      default:
        return false;
    }
  })();
  if (!isReadable) {
    throw badRequest();
  }
  return message as unknown as LiveRequest;
}

export class LiveConnection implements SessionClient {
  size = { cols: 80, rows: 24 };
  private attached: HostSession | undefined;
  private chatTimer: NodeJS.Timeout | undefined;
  private chatWatch = 0;
  private hasAnsweredPing = true;
  private readonly pingTimer: NodeJS.Timeout;
  private readonly messageBucket = new TokenBucket(MESSAGE_BURST, MESSAGES_PER_SECOND);

  constructor(readonly phoneId: string, private readonly socket: WebSocket, private readonly access: LiveAccess) {
    socket.on("message", (data, isBinary) => this.receive(isBinary ? "" : String(data)));
    socket.on("pong", () => (this.hasAnsweredPing = true));
    // An oversized or malformed frame ends in a close, which is all it needs.
    socket.on("error", () => undefined);
    socket.on("close", () => this.release());
    this.pingTimer = setInterval(() => this.ping(), PING_EVERY_MS);
  }

  send(event: LiveEvent | HostMessage): void {
    if (this.backlogBytes() > MAX_BACKLOG_BYTES) {
      this.socket.terminate();
    } else if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(event));
    }
  }

  backlogBytes(): number {
    return this.socket.bufferedAmount;
  }

  drained(): void {
    this.attached?.clientDrained(this);
  }

  close(code: number, reason: string): void {
    this.release();
    this.socket.close(code, reason);
    this.socket.terminate();
  }

  private receive(text: string): void {
    if (!this.messageBucket.take()) {
      this.close(TOO_MANY_MESSAGES_CLOSE_CODE, "too many messages");
      return;
    }
    try {
      this.handle(parseLiveRequest(text));
    } catch (error) {
      this.sendFailure(error);
    }
  }

  private handle(request: LiveRequest): void {
    switch (request.type) {
      case "watchChat":
        this.watchChat(request.sessionId, request.after);
        return;
      case "unwatchChat":
        this.stopChat();
        return;
      case "attach": {
        const hostSession = this.access.hostSessionOf(request.sessionId);
        this.attached?.detach(this);
        this.attached = hostSession;
        this.size = { cols: request.cols, rows: request.rows };
        this.send({ type: "attached", sessionId: request.sessionId });
        hostSession.attach(this);
        return;
      }
      case "detach":
        this.attached?.detach(this);
        this.attached = undefined;
        return;
      case "input":
        this.attached?.receiveInput(this, request.data);
        return;
      case "resize":
        this.attached?.resizeClient(this, { cols: request.cols, rows: request.rows });
        return;
    }
  }

  private watchChat(sessionId: string, after: string): void {
    this.stopChat();
    const watch = this.chatWatch;
    const follower = new ChatFollower(after);
    const isWatching = (): boolean => this.chatWatch === watch;
    const readNew = async (): Promise<void> => {
      const isCaughtUp = this.backlogBytes() < CHAT_BACKLOG_LIMIT_BYTES;
      const news = isCaughtUp ? await follower.readNew(await this.access.transcriptOf(sessionId), await this.access.filesOf(sessionId)) : undefined;
      if (!isWatching()) {
        return;
      }
      if (news?.kind === "lost") {
        this.stopChat();
        this.send({ type: "chatReset", sessionId });
        return;
      }
      if (news?.kind === "messages") {
        this.access.markSeen(sessionId);
        this.send({ type: "messages", sessionId, messages: news.messages, after: news.after });
      }
      scheduleRead();
    };
    const scheduleRead = (delayMs = CHAT_POLL_MS): void => {
      this.chatTimer = setTimeout(() => {
        readNew().catch((error: unknown) => {
          if (isWatching()) {
            this.stopChat();
            this.sendFailure(error);
          }
        });
      }, delayMs);
    };
    this.access.markSeen(sessionId);
    scheduleRead(0);
  }

  private stopChat(): void {
    this.chatWatch += 1;
    clearTimeout(this.chatTimer);
  }

  private sendFailure(error: unknown): void {
    const { code, message }: { code: PhoneErrorCode; message: string } =
      error instanceof PhoneError ? error : new PhoneError("internal", "The host could not do that");
    if (!(error instanceof PhoneError)) {
      this.access.logFailure(error);
    }
    this.send({ type: "error", code, message });
  }

  private ping(): void {
    if (!this.hasAnsweredPing) {
      this.socket.terminate();
      return;
    }
    this.hasAnsweredPing = false;
    this.socket.ping();
  }

  private release(): void {
    clearInterval(this.pingTimer);
    this.stopChat();
    this.attached?.detach(this);
    this.attached = undefined;
  }
}
