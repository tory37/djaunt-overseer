import * as path from "path";
import { AGY_SESSION_KIND, isAgySession } from "./agyTranscript";
import { CODEX_SESSION_KIND, isCodexSession } from "./codexRollout";
import { LiveSession } from "./liveParse";

const ROW_TITLE_PREFIXES: Record<string, string> = { [CODEX_SESSION_KIND]: "Codex", [AGY_SESSION_KIND]: "Antigravity" };
const CONTEXT_VALUE_PREFIXES: Record<string, string> = { [CODEX_SESSION_KIND]: "codexSession", [AGY_SESSION_KIND]: "agySession" };
const CLAUDE_CONTEXT_VALUE_PREFIX = "session";

// Codex and Antigravity sessions take no slash commands, `claude --resume`, forks, or transcript reads.
export function isNonClaudeSession(liveSession: LiveSession | undefined): boolean {
  return isCodexSession(liveSession) || isAgySession(liveSession);
}

// Other AIs' sessions have no Claude transcript to pin from, so a live one is a row without being pinned.
export function withCliRows(pinnedSessionIds: string[], cliSessions: LiveSession[]): string[] {
  const pinnedIds = new Set(pinnedSessionIds);
  const unpinnedCliIds = cliSessions.map((cliSession) => cliSession.sessionId).filter((sessionId) => !pinnedIds.has(sessionId));
  return [...pinnedSessionIds, ...unpinnedCliIds];
}

export function cliRowTitles(cliSessions: LiveSession[]): Record<string, string> {
  return Object.fromEntries(cliSessions.map((cliSession) => [cliSession.sessionId, cliRowTitle(cliSession)]));
}

function cliRowTitle(cliSession: LiveSession): string {
  const folderName = cliSession.cwd === undefined ? undefined : path.basename(cliSession.cwd);
  return [ROW_TITLE_PREFIXES[cliSession.kind], folderName, cliSession.model].filter(Boolean).join(" · ");
}

// Every Claude row menu matches `session.`, so another AI's row takes its own prefix to keep Claude-only actions off it.
export function sessionContextValue(state: string, isTitleLocked: boolean, liveKind: string | undefined): string {
  const prefix = (liveKind === undefined ? undefined : CONTEXT_VALUE_PREFIXES[liveKind]) ?? CLAUDE_CONTEXT_VALUE_PREFIX;
  return isTitleLocked ? `${prefix}.${state}.titleLocked` : `${prefix}.${state}`;
}
