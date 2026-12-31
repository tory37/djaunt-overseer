import { CliLaunch, launchOfSession, mayHaveStartedOne, pairLaunches, PairableSession, PairingWindow } from "./launchPairing";

const CODEX_SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCodexSessionId(sessionId: string): boolean {
  return CODEX_SESSION_ID_PATTERN.test(sessionId);
}

export function resumeCodexCommand(sessionId: string): string | undefined {
  return isCodexSessionId(sessionId) ? `codex resume ${sessionId}` : undefined;
}

// Codex runs on its own default model; the user switches with /model inside the session.
export const NEW_CODEX_SESSION_COMMAND = "codex";

// Codex shows setup screens in a new folder before it writes the rollout, so a launch can precede its session by minutes.
const CODEX_PAIRING_WINDOW: PairingWindow = { maxLaunchToSessionMs: 10 * 60_000, startClockSlackMs: 0, waitsForFolder: false };

const UUID_V7_TIMESTAMP_HEX_LENGTH = 12;

export type CodexLaunch = CliLaunch;

export interface CodexSessionCandidate {
  sessionId: string;
  cwd: string | undefined;
  isExecRun?: boolean;
}

// Codex session ids are UUIDv7, whose first 48 bits are the creation time in ms.
export function codexSessionStartMs(sessionId: string): number | undefined {
  if (!isCodexSessionId(sessionId) || sessionId[14] !== "7") {
    return undefined;
  }
  return parseInt(sessionId.replace(/-/g, "").slice(0, UUID_V7_TIMESTAMP_HEX_LENGTH), 16);
}

// Codex always records its folder, so a session without one is never a launch's.
function pairableCodexSession(codexSession: CodexSessionCandidate): PairableSession {
  const startedAtMs = codexSession.cwd === undefined ? undefined : codexSessionStartMs(codexSession.sessionId);
  return { ...codexSession, startedAtMs };
}

export function launchOfCodexSession<T extends CodexLaunch>(launches: T[], codexSession: CodexSessionCandidate): T | undefined {
  return launchOfSession(launches, pairableCodexSession(codexSession), CODEX_PAIRING_WINDOW);
}

export function pairCodexLaunches<T extends CodexLaunch, S extends CodexSessionCandidate>(
  launches: T[],
  codexSessions: S[],
): { launch: T; codexSession: S }[] {
  const pairableSessions = codexSessions.map((codexSession) => ({ ...pairableCodexSession(codexSession), codexSession }));
  return pairLaunches(launches, pairableSessions, CODEX_PAIRING_WINDOW).map(({ launch, session }) => ({
    launch,
    codexSession: session.codexSession,
  }));
}

export function mayHaveStartedCodexChat(launch: CodexLaunch, codexSessions: CodexSessionCandidate[]): boolean {
  return mayHaveStartedOne(launch, codexSessions.map(pairableCodexSession), CODEX_PAIRING_WINDOW);
}

// Slash commands, `claude --resume`, forks, and transcript reads only work on Claude sessions.
export function withoutNonClaudeSessions<T extends { sessionId: string }>(
  sessions: T[],
  isNonClaudeRow: (sessionId: string) => boolean,
): T[] {
  return sessions.filter((session) => !isNonClaudeRow(session.sessionId));
}
