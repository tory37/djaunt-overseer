import * as path from "path";
import { AGY_SESSION_KIND, isAgySession } from "./agyTranscript";
import { SessionAi, sessionAiName } from "./aiChoice";
import { CODEX_SESSION_KIND, isCodexSession } from "./codexRollout";
import { LiveSession } from "./liveParse";

const CONTEXT_VALUE_PREFIXES: Record<string, string> = { [CODEX_SESSION_KIND]: "codexSession", [AGY_SESSION_KIND]: "agySession" };
const CLAUDE_CONTEXT_VALUE_PREFIX = "session";

// Claude reports process kinds such as "interactive". Suspended and pending rows also belong to Claude.
export function liveSessionAi(liveSession: LiveSession | undefined): SessionAi {
  if (isCodexSession(liveSession)) {
    return CODEX_SESSION_KIND;
  }
  return isAgySession(liveSession) ? AGY_SESSION_KIND : "claude";
}

export function sessionRowText(liveSession: LiveSession | undefined, details: string[]) {
  const aiName = sessionAiName(liveSessionAi(liveSession));
  return {
    description: [aiName, ...details].filter(Boolean).join(" · "),
    aiTooltip: [`AI: ${aiName}`, liveSession?.model].filter(Boolean).join(" · "),
  };
}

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
  // The row description already leads with the AI name, so the title names it only when nothing else is known.
  return [folderName, cliSession.model].filter(Boolean).join(" · ") || sessionAiName(liveSessionAi(cliSession));
}

// Every Claude row menu matches `session.`, so another AI's row takes its own prefix to keep Claude-only actions off it.
export function sessionContextValue(state: string, isTitleLocked: boolean, liveKind: string | undefined): string {
  const prefix = (liveKind === undefined ? undefined : CONTEXT_VALUE_PREFIXES[liveKind]) ?? CLAUDE_CONTEXT_VALUE_PREFIX;
  return isTitleLocked ? `${prefix}.${state}.titleLocked` : `${prefix}.${state}`;
}
