export const PROTOCOL_VERSION = 2;
export const MAX_CLIENT_MESSAGE_CHARS = 1024 * 1024;
const MAX_TERMINAL_DIMENSION = 1000;
const SESSION_ID_PATTERN = /^[\w.-]{1,128}$/;

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface SessionLaunch extends TerminalSize {
  sessionId: string;
  cli?: string;
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface HostedSession extends TerminalSize {
  sessionId: string;
  cli?: string;
  pid: number;
  cwd: string;
  clientPids: number[];
}

export interface HostStatus {
  buildHash?: string;
  sessionCount: number;
  isDraining: boolean;
}

export type HostRequest =
  | { type: "start"; launch: SessionLaunch }
  | { type: "list" }
  | { type: "status" }
  | { type: "drain" }
  | { type: "cancelDrain" }
  | { type: "replaceWhenIdle" }
  | { type: "shutdown" }
  | { type: "end"; sessionId: string }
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
  | { type: "reply"; requestId: number; sessions?: HostedSession[]; status?: HostStatus }
  | { type: "error"; requestId?: number; message: string }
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

function parseObject(line: string): Record<string, unknown> | undefined {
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

function isSize(value: Record<string, unknown>): boolean {
  return isDimension(value.cols) && isDimension(value.rows);
}

function isSessionId(value: unknown): boolean {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

function isLaunch(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const launch = value as Record<string, unknown>;
  return (
    isSessionId(launch.sessionId) &&
    (launch.cli === undefined || typeof launch.cli === "string") &&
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
      return Number.isInteger(message.requestId);
    case "end":
      return Number.isInteger(message.requestId) && isSessionId(message.sessionId);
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
