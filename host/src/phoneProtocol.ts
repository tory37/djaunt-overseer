import { ContextUse } from "../../src/claudeLimits";
import { ClaudeModel } from "../../src/claudeModels";
import { UsageReport } from "../../src/usageLimits";
import { AskContent, PairingOffer, parseObject, SavedPrompt, SessionState, TerminalSize } from "./protocol";

export const PHONE_PROTOCOL_VERSION = 1;
export const PROTOCOL_HEADER = "x-overseer-protocol";
export const CHAT_START_CURSOR = "start";

export type PhoneAi = "claude" | "codex" | "agy";
export const PHONE_AIS: readonly PhoneAi[] = ["claude", "codex", "agy"];

export type PhoneErrorCode =
  | "alreadyRunning"
  | "askGone"
  | "askTooLong"
  | "badRequest"
  | "browserBlocked"
  | "cantEnd"
  | "cantNotify"
  | "cantTakeOver"
  | "chatChanged"
  | "cliNotInstalled"
  | "codeIncomplete"
  | "folderExists"
  | "folderMissing"
  | "folderNotMade"
  | "folderNotOffered"
  | "groupGone"
  | "groupsUnknown"
  | "internal"
  | "modelNotSwitched"
  | "notAtPrompt"
  | "notFound"
  | "notHosted"
  | "notRunning"
  | "pairingRefused"
  | "screenChanged"
  | "signInFailed"
  | "takeOverStarted"
  | "tooLarge"
  | "tooManyRequests"
  | "unauthorized"
  | "updateNeeded"
  | "wrongHost";

const STATUS_BY_ERROR_CODE: Record<PhoneErrorCode, number> = {
  alreadyRunning: 409,
  askGone: 409,
  askTooLong: 409,
  badRequest: 400,
  browserBlocked: 403,
  cantEnd: 409,
  cantNotify: 409,
  cantTakeOver: 409,
  chatChanged: 409,
  cliNotInstalled: 400,
  codeIncomplete: 400,
  folderExists: 409,
  folderMissing: 409,
  folderNotMade: 409,
  folderNotOffered: 400,
  groupGone: 409,
  groupsUnknown: 409,
  internal: 500,
  modelNotSwitched: 409,
  notAtPrompt: 409,
  notFound: 404,
  notHosted: 409,
  notRunning: 409,
  pairingRefused: 403,
  screenChanged: 409,
  signInFailed: 409,
  takeOverStarted: 409,
  tooLarge: 413,
  tooManyRequests: 429,
  unauthorized: 401,
  updateNeeded: 426,
  wrongHost: 403,
};

// Its message goes to the phone, so it never repeats what the phone sent.
export class PhoneError extends Error {
  constructor(readonly code: PhoneErrorCode, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
  }

  get httpStatus(): number {
    return STATUS_BY_ERROR_CODE[this.code];
  }

  get body(): Record<string, unknown> {
    return { error: this.code, message: this.message, ...this.details };
  }
}

export interface PhoneSession {
  sessionId: string;
  parentSessionId?: string;
  // A new Codex or Antigravity session has only its launch id until its first prompt.
  launchId?: string;
  title: string;
  group: string | null;
  // null in Ungrouped, and while the groups aren't known.
  groupId: string | null;
  status: string | null;
  ai: PhoneAi;
  folder: string | null;
  state: SessionState;
  isHosted: boolean;
  needsAnswer?: true;
  // It waits for something that only its screen shows.
  needsScreen?: true;
  isCompacting?: true;
  // Missing while the AI hasn't said it.
  context?: ContextUse;
  // Such as "Opus 5.6".
  model?: string;
  takeOver?: PhoneTakeOver;
}

// In the sidebar's order, with the empty ones. Ungrouped has the id null, and is there only while it holds a session.
export interface PhoneGroup {
  groupId: string | null;
  title: string;
}

// groups is missing while the host doesn't know them, and then they can't be edited.
export interface SessionList {
  sessions: PhoneSession[];
  groups?: PhoneGroup[];
}

// failed stays until someone dismisses it, tries again or hosts the session another way.
export interface PhoneTakeOver {
  stage: "waiting" | "running" | "failed";
  endsAtMs?: number;
  message?: string;
}

// What runs besides the turn itself, and ends with the program.
export interface BackgroundWork {
  subagents: number;
  shells: number;
  monitors: number;
  wakeups: number;
}

// unknown: the chat doesn't tell whether anything runs in the background.
export type TakeOverActivity = "idle" | "busy" | "background" | "unknown";

export interface TakeOverCheck {
  canTakeOver: boolean;
  reason: string | null;
  activity: TakeOverActivity;
  backgroundWork: BackgroundWork | null;
}

// What the terminal shows now, without its colors. The id is the same for the same text.
export interface ShownScreen {
  screenId: string;
  text: string;
}

export type PhoneAsk = { askId: string; sessionId: string; askedAtMs: number } & AskContent;

// movedToTerminal and expired leave the question open in the terminal. withdrawn: Claude no longer asks.
export type AskOutcome = "allowed" | "denied" | "answered" | "movedToTerminal" | "expired" | "withdrawn";

export type FileKind = "image" | "text" | "other";

export interface FileReference {
  path: string;
  name: string;
  kind: FileKind;
  sizeBytes: number;
  modifiedAtMs: number;
}

// A folder has sizeBytes 0 and kind "other".
export interface FolderEntry extends FileReference {
  isFolder: boolean;
}

export interface FolderListing {
  folder: string;
  dir: string;
  parent: string | null;
  entries: FolderEntry[];
  isCut: boolean;
}

interface MessageBase {
  id: string;
  atMs: number | null;
}

// Of the text kinds, only assistant messages get files.
export type ChatMessage =
  | (MessageBase & { kind: "user" | "assistant" | "notice"; text: string; isTruncated?: true; needsSignIn?: true; files?: FileReference[] })
  | (MessageBase & { kind: "toolCall"; callId: string; name: string; summary: string; input: string; isTruncated?: true; files?: FileReference[] })
  | (MessageBase & { kind: "toolResult"; callId: string; text: string; isError: boolean; isTruncated?: true });

export interface ChatPage {
  messages: ChatMessage[];
  before: string | null;
  after: string;
}

export interface StartOptions {
  folders: string[];
  projects: string[];
  places: string[];
  ais: PhoneAi[];
  claudeModels: ClaudeModel[];
  commands: (SavedPrompt & { parameters: string[] })[];
}

export type LiveRequest =
  | { type: "watchChat"; sessionId: string; after: string }
  | { type: "unwatchChat" }
  | ({ type: "attach"; sessionId: string } & TerminalSize)
  | { type: "detach" }
  | { type: "input"; data: string }
  | ({ type: "resize" } & TerminalSize);

export type LiveEvent =
  | ({ type: "sessions" } & SessionList)
  | { type: "asks"; asks: PhoneAsk[] }
  | { type: "askClosed"; askId: string; sessionId: string; outcome: AskOutcome }
  | { type: "messages"; sessionId: string; messages: ChatMessage[]; after: string }
  | { type: "usage"; usage: UsageReport }
  | { type: "chatReset"; sessionId: string }
  | { type: "attached"; sessionId: string }
  | { type: "screen"; data: string }
  | { type: "output"; data: string }
  | { type: "exit"; exitCode: number }
  | { type: "error"; code: PhoneErrorCode; message: string };

export function isPhoneAi(value: unknown): value is PhoneAi {
  return PHONE_AIS.includes(value as PhoneAi);
}

export function pairingLink({ hostName, address, port, secret, expiresAtMs }: PairingOffer): string {
  const fields = new URLSearchParams({
    v: String(PHONE_PROTOCOL_VERSION),
    host: hostName ?? address,
    address,
    port: String(port),
    secret,
    expires: String(expiresAtMs),
  });
  return `overseer://pair?${fields}`;
}

export function requireProtocol(phoneVersion: string | undefined): void {
  if (phoneVersion === String(PHONE_PROTOCOL_VERSION)) {
    return;
  }
  const isPhoneNewer = Number(phoneVersion) > PHONE_PROTOCOL_VERSION;
  const message = isPhoneNewer ? "Update Overseer on the computer." : "Update the Overseer app on this phone.";
  throw new PhoneError("updateNeeded", message, { update: isPhoneNewer ? "computer" : "phone", protocol: PHONE_PROTOCOL_VERSION });
}

export function parsePhoneObject(text: string): Record<string, unknown> {
  const value = parseObject(text);
  if (value === undefined) {
    throw new PhoneError("badRequest", "The request is not a JSON object");
  }
  return value;
}
