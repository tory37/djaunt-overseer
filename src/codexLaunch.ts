import { isCodexSession } from "./codexRollout";
import { LiveSession } from "./liveParse";

const CODEX_SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCodexSessionId(sessionId: string): boolean {
  return CODEX_SESSION_ID_PATTERN.test(sessionId);
}

export function resumeCodexCommand(sessionId: string): string | undefined {
  return isCodexSessionId(sessionId) ? `codex resume ${sessionId}` : undefined;
}

// Slash commands, `claude --resume`, forks, and transcript reads only work on Claude sessions.
export function withoutCodexSessions<T extends { sessionId: string }>(
  sessions: T[],
  liveSessionOf: (sessionId: string) => LiveSession | undefined,
): T[] {
  return sessions.filter((session) => !isCodexSession(liveSessionOf(session.sessionId)));
}
