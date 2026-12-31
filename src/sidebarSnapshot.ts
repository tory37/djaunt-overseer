import { SidebarSnapshot } from "../host/src/protocol";
import { pinnedSessionTitle, SessionGroup } from "./grouping";
import { userGroupIdOf } from "./registry";

export interface SnapshotSources {
  isRunning: (sessionId: string) => boolean;
  isBusy: (sessionId: string) => boolean;
  isReady: (sessionId: string) => boolean;
  statusName: (sessionId: string) => string | undefined;
  cliName: (sessionId: string) => string;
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
    groups: groups.map(({ ref, label, sessions }) => ({
      title: label,
      sessionIds: sessions.map(({ sessionId }) => sessionId),
      groupId: userGroupIdOf(ref) ?? null,
    })),
    sessions: groups
      .flatMap(({ sessions }) => sessions)
      .map((pinned) => {
        const { sessionId, meta, pending } = pinned;
        const status = sources.statusName(sessionId);
        const folder = meta?.resumeCwd ?? meta?.startCwd ?? pending?.cwd;
        return {
          sessionId,
          ...(pinned.parentSessionId === undefined ? {} : { parentSessionId: pinned.parentSessionId }),
          title: pinnedSessionTitle(pinned),
          state: stateOf(sessionId),
          cli: sources.cliName(sessionId),
          ...(status === undefined ? {} : { status }),
          ...(folder === undefined ? {} : { folder }),
        };
      }),
  };
}
