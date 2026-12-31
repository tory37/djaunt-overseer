import * as path from "path";
import { AGY_SESSION_KIND, isAgySession } from "./agyTranscript";
import { SessionAi, sessionAiName } from "./aiChoice";
import { CODEX_SESSION_KIND, isCodexSession } from "./codexRollout";
import { LiveSession } from "./liveParse";
import { PinnedCliSession } from "./registry";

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

// Stands in for a pinned Codex or Antigravity session that is no longer live, so its row keeps its AI, title and folder.
export function restingCliSession(sessionId: string, { kind, cwd, model }: PinnedCliSession): LiveSession {
  return {
    sessionId,
    agentId: undefined,
    pid: undefined,
    kind,
    status: "idle",
    isWaitingWithBackgroundShell: false,
    hasBackgroundShell: false,
    name: undefined,
    cwd,
    processCount: 0,
    model,
  };
}

// Undefined for a row that is not a Codex or Antigravity session.
export function cliSessionOfRow(
  sessionId: string,
  liveSession: LiveSession | undefined,
  pinnedCliSessions: Record<string, PinnedCliSession>,
): LiveSession | undefined {
  if (liveSession !== undefined) {
    return isNonClaudeSession(liveSession) ? liveSession : undefined;
  }
  const pinnedCliSession = pinnedCliSessions[sessionId];
  return pinnedCliSession && restingCliSession(sessionId, pinnedCliSession);
}

// Other AIs' sessions have no Claude transcript to pin from, so a live one is a row without being pinned, unless the user
// removed it or pinned it in another workspace.
export function withCliRows(pinnedSessionIds: string[], cliSessions: LiveSession[], leftOutIds: string[] = []): string[] {
  const skippedIds = new Set([...pinnedSessionIds, ...leftOutIds]);
  const unpinnedCliIds = cliSessions.map((cliSession) => cliSession.sessionId).filter((sessionId) => !skippedIds.has(sessionId));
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
