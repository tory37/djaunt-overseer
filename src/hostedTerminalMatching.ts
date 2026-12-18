import { HostedSession } from "../host/src/protocol";
import { AGY_BINARY_NAME, CLAUDE_BINARY_NAME, CODEX_BINARY_NAME } from "./aiChoice";
import { sessionIdsByTerminalPid } from "./processAncestry";

const OTHER_CLI_NAMES = [CODEX_BINARY_NAME, AGY_BINARY_NAME];

export interface HostedTerminalSessions {
  claudeSessionIdByTerminalPid: Map<number, string>;
  otherCliSessionIdByTerminalPid: Map<number, string>;
  // Claude sessions that Claude's own list does not name yet, as right after a restart.
  unlistedClaudeSessionIdByTerminalPid: Map<number, string>;
}

// With the host, Claude runs under the host and the tab runs only an attach client, so the host's client list joins the two.
// Claude's current session id wins over the id it was launched with, which /clear leaves behind.
export function matchHostedTerminals(
  hostedSessions: HostedSession[],
  ancestorPidsByClientPid: Map<number, number[]>,
  claudeSessionIdByPid: Map<number, string>,
  otherCliSessionIdOf: (hostedSessionId: string) => string | undefined,
): HostedTerminalSessions {
  const hostedSessionsById = new Map(hostedSessions.map((session) => [session.sessionId, session]));
  const hostedSessionIdByTerminalPid = sessionIdsByTerminalPid(
    hostedSessions.flatMap(({ sessionId, clientPids }) =>
      clientPids.map((pid) => ({ sessionId, pid, ancestorPids: ancestorPidsByClientPid.get(pid) ?? [] })),
    ),
  );
  const matches: HostedTerminalSessions = {
    claudeSessionIdByTerminalPid: new Map(),
    otherCliSessionIdByTerminalPid: new Map(),
    unlistedClaudeSessionIdByTerminalPid: new Map(),
  };
  for (const [terminalPid, hostedSessionId] of hostedSessionIdByTerminalPid) {
    const hostedSession = hostedSessionsById.get(hostedSessionId);
    const claudeSessionId = hostedSession && claudeSessionIdByPid.get(hostedSession.pid);
    if (claudeSessionId !== undefined) {
      matches.claudeSessionIdByTerminalPid.set(terminalPid, claudeSessionId);
      continue;
    }
    if (hostedSession?.cli === CLAUDE_BINARY_NAME) {
      matches.unlistedClaudeSessionIdByTerminalPid.set(terminalPid, hostedSessionId);
      continue;
    }
    const isOtherCli = hostedSession?.cli !== undefined && OTHER_CLI_NAMES.includes(hostedSession.cli);
    const otherCliSessionId = isOtherCli ? otherCliSessionIdOf(hostedSessionId) : undefined;
    if (otherCliSessionId !== undefined) {
      matches.otherCliSessionIdByTerminalPid.set(terminalPid, otherCliSessionId);
    }
  }
  return matches;
}
