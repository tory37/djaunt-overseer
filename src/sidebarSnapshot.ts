import { SidebarSnapshot } from "../host/src/protocol";
import { pinnedSessionTitle, SessionGroup } from "./grouping";

export interface SnapshotSources {
  isRunning: (sessionId: string) => boolean;
  isBusy: (sessionId: string) => boolean;
  isReady: (sessionId: string) => boolean;
  statusName: (sessionId: string) => string | undefined;
}

export function sidebarSnapshot(groups: SessionGroup[], sources: SnapshotSources): SidebarSnapshot {
  const stateOf = (sessionId: string): SidebarSnapshot["sessions"][number]["state"] => {
    if (!sources.isRunning(sessionId)) {
      return "suspended";
    }
    if (sources.isBusy(sessionId)) {
      return "working";
    }
    return sources.isReady(sessionId) ? "ready" : "idle";
  };
  return {
    groups: groups.map(({ label, sessions }) => ({ title: label, sessionIds: sessions.map(({ sessionId }) => sessionId) })),
    sessions: groups
      .flatMap(({ sessions }) => sessions)
      .map((pinned) => {
        const status = sources.statusName(pinned.sessionId);
        const session = { sessionId: pinned.sessionId, title: pinnedSessionTitle(pinned), state: stateOf(pinned.sessionId) };
        return status === undefined ? session : { ...session, status };
      }),
  };
}
