export const PROTOCOL_VERSION = 3;
export const MAX_CLIENT_MESSAGE_CHARS = 1024 * 1024;
const MAX_TERMINAL_DIMENSION = 1000;
export const SESSION_STATES = ["working", "ready", "idle", "suspended"] as const;
export type SessionState = (typeof SESSION_STATES)[number];
const SESSION_ID_PATTERN = /^[\w.-]{1,128}$/;

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface SessionLaunch extends TerminalSize {
  sessionId: string;
  cli?: string;
  name?: string;
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface HostedSession extends TerminalSize {
  sessionId: string;
  // The id it was started with, which a later rename leaves in the tabs that show it.
  launchId: string;
  startedAtMs: number;
  // When its terminal got an answer, such as Enter. Only while it still has its launch id, to know which chat it starts.
  answeredAtMs?: number[];
  // Codex, as long: when it first asked whether to trust its folder, and whether it could still come to ask that.
  trustAskedAtMs?: number;
  isStarting?: true;
  cli?: string;
  name?: string;
  pid: number;
  cwd: string;
  clientPids: number[];
}

// A session that a phone moves from a program outside the host into the host.
export interface TakeOverNotice {
  sessionId: string;
  title: string;
  stage: "waiting" | "running" | "done" | "failed";
  endsAtMs?: number;
  message?: string;
  // The old program and what started it, nearest first, so a window knows its own terminal.
  launchPids: number[];
  // The VS Code window that shows the session when the old program ran in none.
  windowPid?: number;
}

export interface HostStatus {
  buildHash?: string;
  sessionCount: number;
  isDraining: boolean;
  phoneLink?: PhoneLink;
  phones?: PairedPhone[];
}

// ready: Tailscale works, and the port stays closed until a phone is paired or pairing.
export type PhoneLink = { kind: "waiting"; reason: string } | { kind: "ready" } | { kind: "open"; address: string; port: number };

export interface PairedPhone {
  phoneId: string;
  name: string;
  pairedAtMs: number;
  lastSeenMs?: number;
  isConnected: boolean;
}

export interface PairingOffer {
  hostName?: string;
  address: string;
  port: number;
  secret: string;
  expiresAtMs: number;
}

// Ungrouped's id is null. An older Overseer sent no ids.
export interface SnapshotGroup {
  title: string;
  sessionIds: string[];
  groupId?: string | null;
}

export type GroupChange =
  | { kind: "create"; groupId: string; name: string }
  | { kind: "rename"; groupId: string; name: string }
  | { kind: "delete"; groupId: string }
  // program: what ran the session in the host then. The edit goes along each time that program's session gets another id.
  | { kind: "move"; sessionId: string; groupId: string | null; program?: string }
  | { kind: "order"; groupIds: (string | null)[] };

export type GroupEdit = GroupChange & { editId: string };

export interface SidebarSnapshot {
  groups: SnapshotGroup[];
  sessions: SnapshotSession[];
  recentFolders?: string[];
  mainFolders?: string[];
  sessionCommands?: SavedPrompt[];
}

export interface SnapshotSession {
  parentSessionId?: string;
  sessionId: string;
  title: string;
  state: SessionState;
  status?: string;
  cli?: string;
  folder?: string;
}

export interface SavedPrompt {
  name: string;
  prompt: string;
}

export interface AskField {
  name: string;
  text: string;
  isCut?: true;
}

export interface AskQuestion {
  header: string;
  question: string;
  options: { label: string; description: string; preview?: string }[];
  isMultiSelect: boolean;
}

// What Claude asks for, with every character that could hide something marked.
export type AskContent = { folder: string; agentName: string | null } & (
  | { kind: "permission"; toolName: string; fields: AskField[]; isCut: boolean; isFolderTrust?: true }
  | { kind: "question"; questions: AskQuestion[] }
);

export interface QuestionAnswer {
  selected: number[];
  text?: string;
}

export type AskDecision = { kind: "allow" } | { kind: "deny"; message?: string } | { kind: "answer"; answers: QuestionAnswer[] };

// notStarted promises that no program ran, so the caller may start the session another way.
export type RefusalReason = "alreadyRunning" | "notStarted";

export type HostRequest =
  | { type: "start"; launch: SessionLaunch }
  | { type: "list" }
  | { type: "status" }
  | { type: "drain" }
  | { type: "cancelDrain" }
  | { type: "replaceWhenIdle" }
  | { type: "shutdown" }
  | { type: "find"; sessionId: string }
  | { type: "end"; sessionId: string }
  | { type: "rename"; sessionId: string; newSessionId: string }
  | { type: "type"; sessionId: string; data: string }
  | { type: "publish"; snapshot: SidebarSnapshot }
  | { type: "offerPairing" }
  | { type: "withdrawPairing" }
  | { type: "revokePhone"; phoneId: string }
  | { type: "cancelTakeOver"; sessionId: string }
  | { type: "forgetRemoved"; sessionIds: string[] }
  | { type: "forgetGroupEdits"; editIds: string[] }
  | { type: "askPhone"; askKey: string; content: AskContent }
  | { type: "frontTab"; tabPid: number | null }
  | ({ type: "attach"; sessionId: string } & TerminalSize);

export type ClientMessage =
  | { type: "challenge"; clientNonce: string }
  | { type: "hello"; proof: string; protocolVersion: number; clientPid: number }
  | (HostRequest & { requestId: number })
  | { type: "input"; data: string }
  | ({ type: "resize" } & TerminalSize);

export type HostMessage =
  | { type: "proof"; proof: string; hostNonce: string }
  | { type: "welcome" }
  | {
      type: "reply";
      requestId: number;
      sessions?: HostedSession[];
      takeOvers?: TakeOverNotice[];
      // Removed on a phone. The sidebar removes them too, and then sends forgetRemoved.
      removedSessionIds?: string[];
      // Made on a phone. The sidebar makes them too, in this order, and then sends forgetGroupEdits.
      groupEdits?: GroupEdit[];
      status?: HostStatus;
      pairing?: PairingOffer;
      decision?: AskDecision;
    }
  | { type: "stillAsking" }
  | { type: "error"; requestId?: number; message: string; reason?: RefusalReason }
  | { type: "screen"; data: string }
  | { type: "output"; data: string }
  | { type: "exit"; exitCode: number };

export function encodeMessage(message: ClientMessage | HostMessage): string {
  return `${JSON.stringify(message)}\n`;
}

export class LineDecoder {
  private partialLine = "";

  constructor(private readonly maxLineChars: number) {}

  push(chunk: string): string[] {
    const lines = chunk.split("\n");
    lines[0] = this.partialLine + lines[0];
    this.partialLine = lines.pop() ?? "";
    if ([this.partialLine, ...lines].some((line) => line.length > this.maxLineChars)) {
      throw new Error(`A message is longer than ${this.maxLineChars} characters`);
    }
    return lines;
  }
}

export function parseObject(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function isDimension(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) > 0 && (value as number) <= MAX_TERMINAL_DIMENSION;
}

export function isSize(value: Record<string, unknown>): boolean {
  return isDimension(value.cols) && isDimension(value.rows);
}

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isLaunch(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const launch = value as Record<string, unknown>;
  return (
    isSessionId(launch.sessionId) &&
    isOptionalString(launch.cli) &&
    isOptionalString(launch.name) &&
    typeof launch.file === "string" &&
    launch.file !== "" &&
    Array.isArray(launch.args) &&
    launch.args.every((argument) => typeof argument === "string") &&
    typeof launch.cwd === "string" &&
    typeof launch.env === "object" &&
    launch.env !== null &&
    Object.values(launch.env).every((envValue) => typeof envValue === "string") &&
    isSize(launch)
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isGroupId(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function isGroupEdit(value: unknown): value is GroupEdit {
  const edit = (value ?? {}) as Record<string, unknown>;
  if (typeof edit.editId !== "string") {
    return false;
  }
  switch (edit.kind) {
    case "create":
    case "rename":
      return typeof edit.groupId === "string" && typeof edit.name === "string";
    case "delete":
      return typeof edit.groupId === "string";
    case "move":
      return isSessionId(edit.sessionId) && isGroupId(edit.groupId) && (edit.program === undefined || typeof edit.program === "string");
    case "order":
      return Array.isArray(edit.groupIds) && edit.groupIds.every(isGroupId);
    default:
      return false;
  }
}

function isSavedPrompt(value: unknown): boolean {
  const { name, prompt } = (value ?? {}) as Partial<SavedPrompt>;
  return typeof name === "string" && typeof prompt === "string";
}

export function isSnapshot(value: unknown): value is SidebarSnapshot {
  const { groups, sessions, recentFolders, mainFolders, sessionCommands } = (value ?? {}) as Partial<SidebarSnapshot>;
  return (
    Array.isArray(groups) &&
    groups.every(
      (group) => typeof group?.title === "string" && isStringArray(group.sessionIds) && (group.groupId === undefined || isGroupId(group.groupId)),
    ) &&
    Array.isArray(sessions) &&
    sessions.every(
      (session) =>
        typeof session?.sessionId === "string" &&
        typeof session.title === "string" &&
        SESSION_STATES.includes(session.state) &&
        isOptionalString(session.status) &&
        isOptionalString(session.parentSessionId) &&
        isOptionalString(session.cli) &&
        isOptionalString(session.folder),
    ) &&
    (recentFolders === undefined || isStringArray(recentFolders)) &&
    (mainFolders === undefined || isStringArray(mainFolders)) &&
    (sessionCommands === undefined || (Array.isArray(sessionCommands) && sessionCommands.every(isSavedPrompt)))
  );
}

export function onlySnapshotFields({ groups, sessions, recentFolders, mainFolders, sessionCommands }: SidebarSnapshot): SidebarSnapshot {
  return {
    groups: groups.map(({ title, sessionIds, groupId }) => ({ title, sessionIds, ...(groupId === undefined ? {} : { groupId }) })),
    sessions: sessions.map(({ sessionId, parentSessionId, title, state, status, cli, folder }) => ({
      sessionId,
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
      title,
      state,
      ...(status === undefined ? {} : { status }),
      ...(cli === undefined ? {} : { cli }),
      ...(folder === undefined ? {} : { folder }),
    })),
    ...(recentFolders === undefined ? {} : { recentFolders }),
    ...(mainFolders === undefined ? {} : { mainFolders }),
    ...(sessionCommands === undefined ? {} : { sessionCommands: sessionCommands.map(({ name, prompt }) => ({ name, prompt })) }),
  };
}

function isAskField(value: unknown): boolean {
  const { name, text, isCut } = (value ?? {}) as Partial<AskField>;
  return typeof name === "string" && typeof text === "string" && (isCut === undefined || isCut === true);
}

function isAskOption(value: unknown): boolean {
  const { label, description, preview } = (value ?? {}) as Partial<AskQuestion["options"][number]>;
  return typeof label === "string" && typeof description === "string" && isOptionalString(preview);
}

function isAskQuestion(value: unknown): boolean {
  const { header, question, options, isMultiSelect } = (value ?? {}) as Partial<AskQuestion>;
  const isText = typeof header === "string" && typeof question === "string";
  return isText && typeof isMultiSelect === "boolean" && Array.isArray(options) && options.every(isAskOption);
}

function isAskContent(value: unknown): value is AskContent {
  const content = (value ?? {}) as Record<string, unknown>;
  if (typeof content.folder !== "string" || (content.agentName !== null && typeof content.agentName !== "string")) {
    return false;
  }
  if (content.kind === "question") {
    return Array.isArray(content.questions) && content.questions.length > 0 && content.questions.every(isAskQuestion);
  }
  const areFieldsValid = Array.isArray(content.fields) && content.fields.every(isAskField);
  return content.kind === "permission" && typeof content.toolName === "string" && typeof content.isCut === "boolean" && areFieldsValid;
}

function isQuestionAnswer(value: unknown): boolean {
  const { selected, text } = (value ?? {}) as Partial<QuestionAnswer>;
  return Array.isArray(selected) && selected.every(Number.isInteger) && isOptionalString(text);
}

export function isAskDecision(value: unknown): value is AskDecision {
  const decision = (value ?? {}) as Record<string, unknown>;
  switch (decision.kind) {
    case "allow":
      return true;
    case "deny":
      return isOptionalString(decision.message);
    case "answer":
      return Array.isArray(decision.answers) && decision.answers.every(isQuestionAnswer);
    default:
      return false;
  }
}

function isClientMessage(message: Record<string, unknown>): boolean {
  switch (message.type) {
    case "challenge":
      return typeof message.clientNonce === "string";
    case "hello":
      return typeof message.proof === "string" && Number.isInteger(message.clientPid) && Number.isInteger(message.protocolVersion);
    case "input":
      return typeof message.data === "string";
    case "resize":
      return isSize(message);
    case "start":
      return Number.isInteger(message.requestId) && isLaunch(message.launch);
    case "list":
    case "status":
    case "drain":
    case "cancelDrain":
    case "replaceWhenIdle":
    case "shutdown":
    case "offerPairing":
    case "withdrawPairing":
      return Number.isInteger(message.requestId);
    case "find":
    case "end":
    case "cancelTakeOver":
      return Number.isInteger(message.requestId) && isSessionId(message.sessionId);
    case "forgetRemoved":
      return Number.isInteger(message.requestId) && isStringArray(message.sessionIds) && message.sessionIds.every(isSessionId);
    case "forgetGroupEdits":
      return Number.isInteger(message.requestId) && isStringArray(message.editIds);
    case "rename":
      return Number.isInteger(message.requestId) && isSessionId(message.sessionId) && isSessionId(message.newSessionId);
    case "type":
      return Number.isInteger(message.requestId) && isSessionId(message.sessionId) && typeof message.data === "string";
    case "revokePhone":
      return Number.isInteger(message.requestId) && typeof message.phoneId === "string";
    case "askPhone":
      return Number.isInteger(message.requestId) && typeof message.askKey === "string" && isAskContent(message.content);
    case "frontTab":
      return Number.isInteger(message.requestId) && (message.tabPid === null || Number.isInteger(message.tabPid));
    case "publish":
      return Number.isInteger(message.requestId) && isSnapshot(message.snapshot);
    case "attach":
      return Number.isInteger(message.requestId) && isSessionId(message.sessionId) && isSize(message);
    default:
      return false;
  }
}

export function parseClientMessage(line: string): ClientMessage | undefined {
  const message = parseObject(line);
  return message !== undefined && isClientMessage(message) ? (message as unknown as ClientMessage) : undefined;
}

export function parseHostMessage(line: string): HostMessage | undefined {
  const message = parseObject(line);
  return typeof message?.type === "string" ? (message as unknown as HostMessage) : undefined;
}
