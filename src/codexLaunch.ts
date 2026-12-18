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
  model: string;
  launchedAtMs: number;
}

export interface CodexSessionCandidate {
  sessionId: string;
  cwd: string | undefined;
  model?: string;
  isExecRun?: boolean;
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

// Codex picks its own session id, so a launched terminal is tied to a session that starts in its folder after it.
// An exec run in the same folder is never a launch's session, and a known model must be the one launched.
export function launchOfCodexSession<T extends CodexLaunch>(launches: T[], codexSession: CodexSessionCandidate): T | undefined {
  const sessionStartMs = codexSessionStartMs(codexSession.sessionId);
  const sessionCwd = codexSession.cwd;
  if (sessionStartMs === undefined || sessionCwd === undefined || codexSession.isExecRun === true) {
    return undefined;
  }
  const candidates = launches.filter(
    (launch) =>
      sameFolder(launch.cwd, sessionCwd) &&
      (codexSession.model === undefined || codexSession.model === launch.model) &&
      launch.launchedAtMs <= sessionStartMs &&
      sessionStartMs - launch.launchedAtMs < LAUNCH_TO_SESSION_MAX_MS,
  );
  return candidates.sort((left, right) => left.launchedAtMs - right.launchedAtMs)[0];
}

// Sessions take launches in start order, each the oldest one left, so two launches in one folder each get their own session.
export function pairCodexLaunches<T extends CodexLaunch, S extends CodexSessionCandidate>(
  launches: T[],
  codexSessions: S[],
): { launch: T; codexSession: S }[] {
  const unpairedLaunches = [...launches];
  const sessionsByStart = [...codexSessions].sort(
    (left, right) => (codexSessionStartMs(left.sessionId) ?? 0) - (codexSessionStartMs(right.sessionId) ?? 0),
  );
  const pairs: { launch: T; codexSession: S }[] = [];
  for (const codexSession of sessionsByStart) {
    const launch = launchOfCodexSession(unpairedLaunches, codexSession);
    if (launch !== undefined) {
      pairs.push({ launch, codexSession });
      unpairedLaunches.splice(unpairedLaunches.indexOf(launch), 1);
    }
  }
  return pairs;
}

function sameFolder(left: string, right: string): boolean {
  const normalize = (folder: string) => folder.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return normalize(left) === normalize(right);
}

// Slash commands, `claude --resume`, forks, and transcript reads only work on Claude sessions.
export function withoutCodexSessions<T extends { sessionId: string }>(sessions: T[], isCodexRow: (sessionId: string) => boolean): T[] {
  return sessions.filter((session) => !isCodexRow(session.sessionId));
}
