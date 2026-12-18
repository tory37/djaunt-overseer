import { isCodexSession } from "./codexRollout";
import { LiveSession } from "./liveParse";

const CODEX_SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCodexSessionId(sessionId: string): boolean {
  return CODEX_SESSION_ID_PATTERN.test(sessionId);
}

export function resumeCodexCommand(sessionId: string): string | undefined {
  return isCodexSessionId(sessionId) ? `codex resume ${sessionId}` : undefined;
}

export const CODEX_MODELS = ["gpt-6-luna", "gpt-6.3-astra"];

const CODEX_MODEL_PATTERN = /^[A-Za-z0-9._-]+$/;

// Codex shows setup screens in a new folder before it writes the rollout, so a launch can precede its session by minutes.
const LAUNCH_TO_SESSION_MAX_MS = 10 * 60_000;

const UUID_V7_TIMESTAMP_HEX_LENGTH = 12;

export interface CodexLaunch {
  cwd: string;
  launchedAtMs: number;
}

export function newCodexSessionCommand(model: string): string | undefined {
  return CODEX_MODEL_PATTERN.test(model) ? `codex -m ${model}` : undefined;
}

// Codex session ids are UUIDv7, whose first 48 bits are the creation time in ms.
export function codexSessionStartMs(sessionId: string): number | undefined {
  if (!isCodexSessionId(sessionId) || sessionId[14] !== "7") {
    return undefined;
  }
  return parseInt(sessionId.replace(/-/g, "").slice(0, UUID_V7_TIMESTAMP_HEX_LENGTH), 16);
}

// Codex picks its own session id, so a launched terminal is tied to the first session that starts in its folder after it.
export function launchOfCodexSession<T extends CodexLaunch>(launches: T[], codexSession: { sessionId: string; cwd: string | undefined }): T | undefined {
  const sessionStartMs = codexSessionStartMs(codexSession.sessionId);
  const sessionCwd = codexSession.cwd;
  if (sessionStartMs === undefined || sessionCwd === undefined) {
    return undefined;
  }
  const candidates = launches.filter(
    (launch) =>
      sameFolder(launch.cwd, sessionCwd) &&
      launch.launchedAtMs <= sessionStartMs &&
      sessionStartMs - launch.launchedAtMs < LAUNCH_TO_SESSION_MAX_MS,
  );
  return candidates.sort((left, right) => right.launchedAtMs - left.launchedAtMs)[0];
}

function sameFolder(left: string, right: string): boolean {
  const normalize = (folder: string) => folder.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return normalize(left) === normalize(right);
}

// Slash commands, `claude --resume`, forks, and transcript reads only work on Claude sessions.
export function withoutCodexSessions<T extends { sessionId: string }>(
  sessions: T[],
  liveSessionOf: (sessionId: string) => LiveSession | undefined,
): T[] {
  return sessions.filter((session) => !isCodexSession(liveSessionOf(session.sessionId)));
}
