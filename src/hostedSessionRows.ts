import * as vscode from "vscode";
import { hostedSessions } from "./hostedSessions";
import { isNonClaudeRow } from "./terminals";
import { Registry } from "./registry";

const SHOWN_LAUNCHES_KEY = "overseer.shownHostedLaunches";

// Each hosted Claude session gets a row once, so one the user removed from the sidebar while it runs stays removed.
export async function addRowsForHostedSessions(registry: Registry, globalState: vscode.Memento): Promise<void> {
  const shownLaunchIds = globalState.get<string[]>(SHOWN_LAUNCHES_KEY, []);
  const sessions = hostedSessions();
  const newSessions = sessions.filter(({ launchId, sessionId }) => !shownLaunchIds.includes(launchId) && !isNonClaudeRow(sessionId, undefined));
  if (newSessions.length === 0) {
    return;
  }
  await globalState.update(SHOWN_LAUNCHES_KEY, sessions.map(({ launchId }) => launchId));
  for (const { sessionId, cwd, startedAtMs } of newSessions.filter((session) => !registry.isPinned(session.sessionId))) {
    await registry.addPendingSession(sessionId, { cwd, createdAtMs: startedAtMs });
    await registry.pin(sessionId);
  }
}
