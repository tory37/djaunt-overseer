import * as fs from "fs";
import * as http from "http";
import * as net from "net";
import { pipeline } from "stream/promises";
import { WebSocketServer } from "ws";
import { UsageReport } from "../../src/usageLimits";
import { readPublishedApp } from "./appRelease";
import { isCursor, readChatPage } from "./chatReader";
import { ClaudeSignIn } from "./claudeSignIn";
import { LiveConnection } from "./liveConnection";
import { PairedPhones, PairingDesk } from "./pairedPhones";
import { LiveEvent, parsePhoneObject, PhoneError, PHONE_PROTOCOL_VERSION, PROTOCOL_HEADER, requireProtocol } from "./phoneProtocol";
import { PhoneAsks } from "./phoneAsks";
import { PhoneNotices } from "./phoneNotices";
import { PhoneSessions } from "./phoneSessions";
import { MAX_UPLOAD_BYTES, PhoneUploads } from "./phoneUploads";
import { isSessionId } from "./protocol";
import { RequestLedger } from "./requestLedger";
import { SidebarGroups } from "./sidebarGroups";
import { TailnetIdentity } from "./tailnetLink";
import { contentTypeOf, fileKindOf } from "./sessionFiles";
import { SessionRemovals } from "./sessionRemovals";
import { TakeOvers } from "./takeOvers";
import { TokenBucket } from "./tokenBucket";

const LOCAL_ADDRESS = "127.0.0.1";
const LIVE_PATH = "/v1/live";
const PAIR_PATH = "/v1/pair";
const APP_RELEASE_PATH = "/v1/app";
const APP_APK_PATH = "/v1/app/apk";
const APK_CONTENT_TYPE = "application/vnd.android.package-archive";
const APK_STALL_LIMIT_MS = 60_000;
const UPLOAD_CONTENT_TYPE = "application/octet-stream";
const UPLOAD_STALL_LIMIT_MS = 60_000;
const SESSION_PATH = /^\/v1\/sessions\/([^/]+)\/(messages|prompt|model|stop|suspend|resume|remove|move|take-over|take-over\/cancel|file|files|screen|screen\/input)$/;
const MAX_SENT_FILE_BYTES = 25 * 1024 * 1024;
const SENT_FILE_STALL_LIMIT_MS = APK_STALL_LIMIT_MS;
const FILE_MODIFIED_HEADER = "X-File-Modified-Ms";
const GROUP_PATH = /^\/v1\/groups\/([^/]+)\/(rename|delete)$/;
const TERMINAL_STAGES: readonly unknown[] = ["page", "size", "draw"];
const ASK_PATH = /^\/v1\/sessions\/([^/]+)\/asks\/([\w-]+)\/answer$/;
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_PAIRING_BODY_BYTES = 4 * 1024;
const MAX_LIVE_MESSAGE_BYTES = 256 * 1024;
const MAX_CONNECTIONS = 128;
const MAX_LIVE_CONNECTIONS_PER_PHONE = 4;
const HEADERS_TIMEOUT_MS = 10_000;
const BODY_TIMEOUT_MS = 20_000;
// Long enough for the largest file over a slow phone connection. Every other body has the shorter limit.
const REQUEST_TIMEOUT_MS = 30 * 60_000;
const TIMEOUT_CHECK_MS = 2_000;
const MAX_PHONE_NAME_CHARS = 60;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const REQUEST_BURST = 60;
const REQUESTS_PER_SECOND = 20;
// Every phone comes through Tailscale's one local connection, so failed sign-ins are counted together. A valid token is never held up by them.
const FAILED_SIGN_IN_BURST = 30;
const FAILED_SIGN_INS_PER_SECOND = 0.5;
const PHONE_GONE_CLOSE_CODE = 4001;
const HOST_CLOSED_CLOSE_CODE = 4002;
const REFUSAL_SEND_MS = 1_000;

export interface PhoneServerOptions {
  port: number;
  computerName: string;
  appFolder: string;
  phones: PairedPhones;
  desk: PairingDesk;
  sessions: PhoneSessions;
  groups: SidebarGroups;
  onGroupsChanged: () => void;
  asks: PhoneAsks;
  takeOvers: TakeOvers;
  removals: SessionRemovals;
  uploads: PhoneUploads;
  maxSentFileBytes?: number;
  notices: PhoneNotices;
  signIn: ClaudeSignIn;
  identity: () => TailnetIdentity | undefined;
  refreshSessions: () => Promise<void>;
  refreshUsage: () => Promise<UsageReport>;
  knownUsage: () => UsageReport | undefined;
  onLive: () => void;
  markSeen: (sessionId: string) => void;
  onPaired: () => void;
  log: (message: string) => void;
  logFailure: (error: unknown) => void;
}

type Body = Record<string, unknown>;

function headerOf(request: http.IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function requestIdOf(body: Body): string {
  if (!isSessionId(body.requestId)) {
    throw new PhoneError("badRequest", "A requestId is needed, so a repeated request runs once");
  }
  return body.requestId;
}

function groupIdFrom(encodedId: string): string {
  try {
    return decodeURIComponent(encodedId);
  } catch {
    throw new PhoneError("badRequest", "The group id is not valid");
  }
}

function asPhoneError(error: unknown): PhoneError {
  return error instanceof PhoneError ? error : new PhoneError("internal", "The host could not do that");
}

async function readBody(request: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Body> {
  if (!/^application\/json\b/.test(headerOf(request, "content-type") ?? "")) {
    throw new PhoneError("badRequest", "The request needs a JSON body");
  }
  const chunks: Buffer[] = [];
  let sizeBytes = 0;
  const deadline = setTimeout(() => request.destroy(), BODY_TIMEOUT_MS);
  try {
    for await (const chunk of request) {
      sizeBytes += (chunk as Buffer).length;
      if (sizeBytes > maxBytes) {
        throw new PhoneError("tooLarge", "The request is too large");
      }
      chunks.push(chunk as Buffer);
    }
  } catch (error) {
    throw error instanceof PhoneError ? error : new PhoneError("badRequest", "The request broke off");
  } finally {
    clearTimeout(deadline);
  }
  return parsePhoneObject(Buffer.concat(chunks).toString("utf8"));
}

function urlOf(request: http.IncomingMessage): URL {
  try {
    return new URL(request.url ?? "/", `http://${LOCAL_ADDRESS}`);
  } catch {
    throw new PhoneError("badRequest", "That isn't a path");
  }
}

export class PhoneServer {
  private readonly server: http.Server;
  private readonly webSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_LIVE_MESSAGE_BYTES, perMessageDeflate: false });
  private readonly live = new Set<LiveConnection>();
  private readonly httpSocketsByPhone = new Map<string, Set<net.Socket>>();
  private readonly bucketByPhone = new Map<string, TokenBucket>();
  private readonly permitByPhone = new Map<string, AbortController>();
  private readonly failedSignIns = new TokenBucket(FAILED_SIGN_IN_BURST, FAILED_SIGN_INS_PER_SECOND);
  private readonly ledger = new RequestLedger();

  constructor(private readonly options: PhoneServerOptions) {
    const serverOptions = { maxHeaderSize: MAX_HEADER_BYTES, connectionsCheckingInterval: TIMEOUT_CHECK_MS };
    this.server = http.createServer(serverOptions, (request, response) => void this.answer(request, response));
    this.server.headersTimeout = HEADERS_TIMEOUT_MS;
    this.server.requestTimeout = REQUEST_TIMEOUT_MS;
    this.server.maxConnections = MAX_CONNECTIONS;
    this.server.on("upgrade", (request, socket, head) => this.upgrade(request, socket as net.Socket, head));
  }

  // Only Tailscale on this computer connects here, and it forwards from this computer's Tailscale address.
  async listen(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, LOCAL_ADDRESS, resolve);
    });
    return `${LOCAL_ADDRESS}:${(this.server.address() as net.AddressInfo).port}`;
  }

  // The connections go first, so no phone reads the end of its permit as the end of its pairing.
  cutOff(): void {
    this.live.forEach((connection) => connection.close(HOST_CLOSED_CLOSE_CODE, "Overseer Mobile is off"));
    this.server.closeAllConnections();
    [...this.permitByPhone.keys()].forEach((phoneId) => this.endPermit(phoneId));
  }

  async close(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve));
    this.cutOff();
    await closed;
  }

  get liveCount(): number {
    return this.live.size;
  }

  isConnected(phoneId: string): boolean {
    return [...this.live].some((connection) => connection.phoneId === phoneId);
  }

  disconnect(phoneId: string): void {
    const connections = [...this.live].filter((connection) => connection.phoneId === phoneId);
    connections.forEach((connection) => connection.close(PHONE_GONE_CLOSE_CODE, "This phone was removed"));
    this.httpSocketsByPhone.get(phoneId)?.forEach((socket) => socket.destroy());
    this.bucketByPhone.delete(phoneId);
    this.endPermit(phoneId);
  }

  push(event: LiveEvent): void {
    this.live.forEach((connection) => connection.send(event));
  }

  private permitOf(phoneId: string): AbortSignal {
    const permit = this.permitByPhone.get(phoneId) ?? new AbortController();
    this.permitByPhone.set(phoneId, permit);
    return permit.signal;
  }

  private endPermit(phoneId: string): void {
    this.permitByPhone.get(phoneId)?.abort(new PhoneError("unauthorized", "This phone was cut off"));
    this.permitByPhone.delete(phoneId);
  }

  private async answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    let status = 200;
    let body: object | undefined;
    try {
      this.requireAppRequest(request);
      const { pathname, searchParams } = urlOf(request);
      body = request.method === "POST" && pathname === PAIR_PATH ? await this.pair(request) : await this.route(request, response, pathname, searchParams);
    } catch (error) {
      const phoneError = asPhoneError(error);
      if (phoneError.code === "internal") {
        this.options.logFailure(error);
      }
      ({ httpStatus: status, body } = phoneError);
      // The rest of a refused body is never read, so the connection can't be used again.
      response.setHeader("Connection", "close");
    }
    if (body === undefined) {
      return;
    }
    const content = JSON.stringify(body);
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(content),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(content);
  }

  // A browser always names itself with these headers, and a web page that reaches this computer by a name of its own sends that name.
  private requireAppRequest(request: http.IncomingMessage): void {
    const isFromBrowser = Object.keys(request.headers).some((name) => name === "origin" || name.startsWith("sec-fetch-"));
    if (isFromBrowser) {
      throw new PhoneError("browserBlocked", "Browsers can't use this");
    }
    const { hostName, addresses = [] } = this.options.identity() ?? {};
    const ownNames = [hostName, ...addresses.map((address) => (net.isIPv6(address) ? `[${address}]` : address))];
    const askedHost = headerOf(request, "host")?.toLowerCase();
    if (!ownNames.some((name) => name !== undefined && `${name}:${this.options.port}`.toLowerCase() === askedHost)) {
      throw new PhoneError("wrongHost", "This computer has another name on Tailscale");
    }
  }

  private requirePhone(request: http.IncomingMessage): string {
    const [, token = ""] = /^Bearer (\S+)$/.exec(headerOf(request, "authorization") ?? "") ?? [];
    const phoneId = this.options.phones.phoneIdOfToken(token);
    if (phoneId === undefined) {
      throw this.signInFailure("unauthorized", "This phone isn't paired with the computer");
    }
    const bucket = this.bucketByPhone.get(phoneId) ?? new TokenBucket(REQUEST_BURST, REQUESTS_PER_SECOND);
    this.bucketByPhone.set(phoneId, bucket);
    if (!bucket.take()) {
      throw new PhoneError("tooManyRequests", "Too many requests. Try again in a moment.");
    }
    this.options.phones.markSeen(phoneId);
    return phoneId;
  }

  private signInFailure(code: "unauthorized" | "pairingRefused", message: string): PhoneError {
    return this.failedSignIns.take() ? new PhoneError(code, message) : new PhoneError("tooManyRequests", "Too many failed tries. Wait a minute.");
  }

  private async pair(request: http.IncomingMessage): Promise<object> {
    requireProtocol(headerOf(request, PROTOCOL_HEADER));
    const { secret, phoneName } = await readBody(request, MAX_PAIRING_BODY_BYTES);
    if (typeof secret !== "string" || typeof phoneName !== "string") {
      throw new PhoneError("badRequest", "Pairing needs a secret and a phoneName");
    }
    if (!this.options.desk.redeem(secret)) {
      throw this.signInFailure("pairingRefused", "That pairing code no longer works. Show a new one on the computer.");
    }
    const name = phoneName.replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim().slice(0, MAX_PHONE_NAME_CHARS) || "Phone";
    const { phoneId, token } = this.options.phones.add(name);
    this.options.onPaired();
    return { phoneId, token, computerName: this.options.computerName, protocol: PHONE_PROTOCOL_VERSION };
  }

  // Undefined means the answer was streamed instead.
  private async route(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    pathname: string,
    query: URLSearchParams,
  ): Promise<object | undefined> {
    const phoneId = this.requirePhone(request);
    const permit = this.permitOf(phoneId);
    this.rememberSocket(phoneId, request.socket);
    // An app too old for this host must still be able to update itself.
    if (request.method === "GET" && pathname === APP_RELEASE_PATH) {
      const published = await readPublishedApp(this.options.appFolder);
      return { release: published?.release ?? null };
    }
    if (request.method === "GET" && pathname === APP_APK_PATH) {
      await this.sendApk(response, permit);
      return undefined;
    }
    requireProtocol(headerOf(request, PROTOCOL_HEADER));
    const { sessions, asks, groups, takeOvers, refreshSessions, computerName } = this.options;
    const [, askingSessionId, askId] = ASK_PATH.exec(pathname) ?? [];
    if (request.method === "POST" && askId !== undefined) {
      const sessionId = this.sessionIdFrom(askingSessionId);
      const body = await readBody(request);
      return this.ledger.once(phoneId, requestIdOf(body), async () => {
        permit.throwIfAborted();
        asks.answer(sessions.hostSessionOf(sessionId), askId, body);
        return {};
      });
    }
    const [, encodedGroupId, groupAction] = GROUP_PATH.exec(pathname) ?? [];
    if (request.method === "POST" && encodedGroupId !== undefined) {
      const groupId = groupIdFrom(encodedGroupId);
      return this.editGroups(request, phoneId, permit, (body) => (groupAction === "rename" ? groups.rename(groupId, body.name) : groups.delete(groupId)));
    }
    const [, encodedId, action] = SESSION_PATH.exec(pathname) ?? [];
    switch (`${request.method} ${encodedId === undefined ? pathname : `/v1/sessions/:id/${action}`}`) {
      case "GET /v1/status":
        return { phoneId, computerName, protocol: PHONE_PROTOCOL_VERSION };
      case "GET /v1/sessions":
        await refreshSessions();
        return sessions.listWithGroups();
      case "GET /v1/asks":
        return { asks: asks.list() };
      case "GET /v1/usage":
        return { usage: await this.options.refreshUsage() };
      case "POST /v1/files":
        return this.receiveFile(request, query, permit);
      case "POST /v1/notifications": {
        const { token } = await readBody(request);
        permit.throwIfAborted();
        return this.options.notices.setPushToken(phoneId, token);
      }
      case "POST /v1/notifications/test":
        await this.options.notices.test(phoneId);
        return {};
      case "POST /v1/sign-in":
        return this.options.signIn.start(phoneId, permit);
      case "POST /v1/sign-in/code": {
        const body = await readBody(request);
        return this.ledger.once(phoneId, requestIdOf(body), async () => {
          await this.options.signIn.finish(phoneId, body, permit);
          return {};
        });
      }
      case "GET /v1/start-options":
        return sessions.startOptions();
      case "POST /v1/sessions": {
        const body = await readBody(request);
        const startOnce = this.ledger.once(phoneId, requestIdOf(body), async () => ({ sessionId: await sessions.start(body, permit) }));
        return this.afterChange(startOnce);
      }
      case "GET /v1/sessions/:id/messages":
        return this.readMessages(this.sessionIdFrom(encodedId), query);
      case "GET /v1/sessions/:id/files": {
        const files = await sessions.filesOf(this.sessionIdFrom(encodedId));
        return files.list(query.get("dir") ?? undefined);
      }
      case "GET /v1/sessions/:id/file":
        await this.sendSessionFile(response, this.sessionIdFrom(encodedId), query, permit);
        return undefined;
      case "POST /v1/sessions/:id/model": {
        const sessionId = this.sessionIdFrom(encodedId);
        const body = await readBody(request);
        const switchOnce = this.ledger.once(phoneId, requestIdOf(body), async () => {
          await sessions.switchModel(sessionId, body.model, permit);
          return {};
        });
        return this.afterChange(switchOnce);
      }
      case "POST /v1/sessions/:id/prompt": {
        const sessionId = this.sessionIdFrom(encodedId);
        const body = await readBody(request);
        return this.ledger.once(phoneId, requestIdOf(body), async () => {
          await sessions.prompt(sessionId, body.text, permit);
          return {};
        });
      }
      case "GET /v1/sessions/:id/screen":
        return sessions.screen(this.sessionIdFrom(encodedId));
      case "POST /v1/sessions/:id/screen/input": {
        const sessionId = this.sessionIdFrom(encodedId);
        const body = await readBody(request);
        return this.ledger.once(phoneId, requestIdOf(body), () => sessions.typeOnScreen(sessionId, body, permit));
      }
      case "POST /v1/terminal-stall": {
        const { stage } = await readBody(request);
        if (!TERMINAL_STAGES.includes(stage)) {
          throw new PhoneError("badRequest", "There is no such stage");
        }
        this.options.log(`the phone's terminal view stalled at: ${stage}`);
        return {};
      }
      case "POST /v1/sessions/:id/stop":
        sessions.stopTurn(this.sessionIdFrom(encodedId));
        return {};
      case "POST /v1/sessions/:id/suspend":
        return this.afterChange(sessions.suspend(this.sessionIdFrom(encodedId), permit).then(() => ({})));
      case "POST /v1/sessions/:id/resume":
        return this.afterChange(sessions.resume(this.sessionIdFrom(encodedId), permit).then(() => ({})));
      case "POST /v1/sessions/:id/remove":
        return this.afterChange(this.options.removals.remove(this.sessionIdFrom(encodedId), permit).then(() => ({})));
      case "POST /v1/sessions/:id/move": {
        const sessionId = this.sessionIdFrom(encodedId);
        return this.editGroups(request, phoneId, permit, (body) => sessions.moveToGroup(sessionId, body.groupId));
      }
      case "POST /v1/groups":
        return this.editGroups(request, phoneId, permit, (body) => ({ groupId: groups.create(body.name) }));
      case "POST /v1/groups/order":
        return this.editGroups(request, phoneId, permit, (body) => groups.order(body.groupIds));
      case "GET /v1/sessions/:id/take-over":
        await refreshSessions();
        return takeOvers.check(this.sessionIdFrom(encodedId));
      case "POST /v1/sessions/:id/take-over": {
        const sessionId = this.sessionIdFrom(encodedId);
        const body = await readBody(request);
        const { when } = body;
        if (when !== "now" && when !== "idle") {
          throw new PhoneError("badRequest", "A take over happens now or idle");
        }
        return this.ledger.once(phoneId, requestIdOf(body), async () => {
          await refreshSessions();
          await takeOvers.begin(sessionId, when, permit);
          return {};
        });
      }
      case "POST /v1/sessions/:id/take-over/cancel": {
        const sessionId = this.sessionIdFrom(encodedId);
        const body = await readBody(request);
        return this.ledger.once(phoneId, requestIdOf(body), async () => {
          takeOvers.cancel(sessionId);
          return {};
        });
      }
      default:
        throw new PhoneError("notFound", "There is no such request");
    }
  }

  private async editGroups(
    request: http.IncomingMessage,
    phoneId: string,
    permit: AbortSignal,
    edit: (body: Body) => object | void,
  ): Promise<object> {
    const body = await readBody(request);
    return this.ledger.once(phoneId, requestIdOf(body), async () => {
      permit.throwIfAborted();
      const answer = edit(body) ?? {};
      this.options.onGroupsChanged();
      return answer;
    });
  }

  private async sendApk(response: http.ServerResponse, permit: AbortSignal): Promise<void> {
    const published = await readPublishedApp(this.options.appFolder);
    if (published === undefined) {
      throw new PhoneError("notFound", "The computer has no app to install");
    }
    permit.throwIfAborted();
    response.setTimeout(APK_STALL_LIMIT_MS);
    response.writeHead(200, {
      "Content-Type": APK_CONTENT_TYPE,
      "Content-Length": published.release.sizeBytes,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    try {
      await pipeline(fs.createReadStream(published.apkPath), response, { signal: permit });
    } catch {
      response.destroy();
    }
  }

  private async receiveFile(request: http.IncomingMessage, query: URLSearchParams, permit: AbortSignal): Promise<object> {
    const name = query.get("name");
    if (name === null || headerOf(request, "content-type") !== UPLOAD_CONTENT_TYPE) {
      throw new PhoneError("badRequest", "A file needs a name and a binary body");
    }
    if (Number(headerOf(request, "content-length") ?? 0) > MAX_UPLOAD_BYTES) {
      throw new PhoneError("tooLarge", "A file can be up to 50 MB");
    }
    request.setTimeout(UPLOAD_STALL_LIMIT_MS, () => request.destroy());
    try {
      return { path: await this.options.uploads.save(name, request, permit) };
    } catch (error) {
      throw request.complete || error instanceof PhoneError ? error : new PhoneError("badRequest", "The upload broke off");
    } finally {
      request.setTimeout(0);
    }
  }

  private async afterChange(change: Promise<object>): Promise<object> {
    const answer = await change;
    await this.options.refreshSessions();
    return answer;
  }

  private async readMessages(sessionId: string, query: URLSearchParams): Promise<object> {
    const before = query.get("before") ?? undefined;
    const limit = Number(query.get("limit") ?? DEFAULT_PAGE_SIZE);
    if ((before !== undefined && !isCursor(before)) || !Number.isInteger(limit) || limit < 1) {
      throw new PhoneError("badRequest", "The page is asked for with a cursor and a limit");
    }
    const transcript = await this.options.sessions.transcriptOf(sessionId);
    this.options.markSeen(sessionId);
    return readChatPage(transcript, before, Math.min(limit, MAX_PAGE_SIZE), await this.options.sessions.filesOf(sessionId));
  }

  // Opened before it is checked again, so a file swapped for another after the check is never sent.
  private async sendSessionFile(response: http.ServerResponse, sessionId: string, query: URLSearchParams, permit: AbortSignal): Promise<void> {
    const requestedPath = query.get("path");
    if (requestedPath === null) {
      throw new PhoneError("badRequest", "A file is asked for with its path");
    }
    const servable = await (await this.options.sessions.filesOf(sessionId)).servableFile(requestedPath);
    const file = await fs.promises.open(servable.realPath, "r").catch(() => undefined);
    if (file === undefined) {
      throw new PhoneError("notFound", "There is no such file");
    }
    let isStreaming = false;
    try {
      const stats = await file.stat({ bigint: true });
      if (!stats.isFile() || stats.dev !== servable.device || stats.ino !== servable.inode) {
        throw new PhoneError("notFound", "There is no such file");
      }
      const sizeBytes = Number(stats.size);
      if (sizeBytes > (this.options.maxSentFileBytes ?? MAX_SENT_FILE_BYTES)) {
        throw new PhoneError("tooLarge", "The file is too large to send to a phone");
      }
      permit.throwIfAborted();
      response.setTimeout(SENT_FILE_STALL_LIMIT_MS);
      response.writeHead(200, {
        "Content-Type": contentTypeOf(servable.name, await fileKindOf(servable.realPath, sizeBytes)),
        "Content-Length": sizeBytes,
        "Content-Disposition": "attachment",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        [FILE_MODIFIED_HEADER]: String(stats.mtimeMs),
      });
      isStreaming = true;
      await pipeline(file.createReadStream({ start: 0, end: Math.max(sizeBytes - 1, 0) }), response, { signal: permit });
    } catch (error) {
      if (!isStreaming) {
        throw error;
      }
      response.destroy();
    } finally {
      await file.close().catch(() => undefined);
    }
  }

  private sessionIdFrom(encodedId: string): string {
    let sessionId: string | undefined;
    try {
      sessionId = decodeURIComponent(encodedId);
    } catch {
      sessionId = undefined;
    }
    if (!isSessionId(sessionId)) {
      throw new PhoneError("badRequest", "That isn't a session id");
    }
    return sessionId;
  }

  private rememberSocket(phoneId: string, socket: net.Socket): void {
    const sockets = this.httpSocketsByPhone.get(phoneId) ?? new Set<net.Socket>();
    this.httpSocketsByPhone.set(phoneId, sockets);
    if (!sockets.has(socket)) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    }
  }

  private upgrade(request: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
    socket.on("error", () => socket.destroy());
    let phoneId: string;
    try {
      this.requireAppRequest(request);
      phoneId = this.requirePhone(request);
      requireProtocol(headerOf(request, PROTOCOL_HEADER));
      if (request.url !== LIVE_PATH) {
        throw new PhoneError("notFound", "There is no such connection");
      }
      if ([...this.live].filter((connection) => connection.phoneId === phoneId).length >= MAX_LIVE_CONNECTIONS_PER_PHONE) {
        throw new PhoneError("tooManyRequests", "This phone has too many open connections");
      }
    } catch (error) {
      this.refuseUpgrade(socket, asPhoneError(error));
      return;
    }
    this.webSockets.handleUpgrade(request, socket, head, (webSocket) => {
      const { sessions, asks, markSeen, logFailure, knownUsage, onLive } = this.options;
      const connection = new LiveConnection(phoneId, webSocket, {
        transcriptOf: (sessionId) => sessions.transcriptOf(sessionId),
        filesOf: (sessionId) => sessions.filesOf(sessionId),
        hostSessionOf: (sessionId) => sessions.hostSessionOf(sessionId),
        markSeen,
        logFailure,
      });
      this.live.add(connection);
      asks.phonesChanged();
      webSocket.on("close", () => {
        this.live.delete(connection);
        asks.phonesChanged();
      });
      socket.on("drain", () => connection.drained());
      connection.send({ type: "sessions", ...sessions.listWithGroups() });
      connection.send({ type: "asks", asks: asks.list() });
      const usage = knownUsage();
      if (usage !== undefined) {
        connection.send({ type: "usage", usage });
      }
      onLive();
    });
  }

  // A client that never closes its side, or never reads, would keep its place among the allowed connections.
  private refuseUpgrade(socket: net.Socket, { httpStatus, body }: PhoneError): void {
    const content = JSON.stringify(body);
    const headers = ["Connection: close", "Content-Type: application/json", `Content-Length: ${Buffer.byteLength(content)}`];
    socket.resume();
    socket.write(`HTTP/1.1 ${httpStatus} ${http.STATUS_CODES[httpStatus]}\r\n${headers.join("\r\n")}\r\n\r\n${content}`);
    socket.destroySoon();
    setTimeout(() => socket.destroy(), REFUSAL_SEND_MS).unref();
  }
}
