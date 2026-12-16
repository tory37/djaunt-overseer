export const MAX_ANCESTOR_DEPTH = 3;

export interface ClaudeProcess {
  sessionId: string;
  pid: number;
  ancestorPids: number[];
}

// Parses lines of "<pid> <parent pid>"; lines that don't parse are skipped.
export function parseProcessTable(processTableText: string): Map<number, number> {
  const parentPidByPid = new Map<number, number>();
  for (const line of processTableText.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match !== null) {
      parentPidByPid.set(Number(match[1]), Number(match[2]));
    }
  }
  return parentPidByPid;
}

export function ancestorPidsOf(parentPidByPid: Map<number, number>, pid: number, maxDepth = MAX_ANCESTOR_DEPTH): number[] {
  const ancestorPids: number[] = [];
  const seenPids = new Set([pid]);
  let currentPid = pid;
  while (ancestorPids.length < maxDepth) {
    const parentPid = parentPidByPid.get(currentPid);
    if (parentPid === undefined || parentPid === 0 || seenPids.has(parentPid)) {
      break;
    }
    ancestorPids.push(parentPid);
    seenPids.add(parentPid);
    currentPid = parentPid;
  }
  return ancestorPids;
}

// A pid that is Claude's own always maps to its session. An ancestor maps only while one session claims it;
// a shared ancestor (the editor, say) and everything above it are left out, so a terminal never matches two sessions.
export function sessionIdsByTerminalPid(claudeProcesses: ClaudeProcess[]): Map<number, string> {
  const claudePids = new Set(claudeProcesses.map((claude) => claude.pid));
  const claimingSessionIdsByPid = new Map<number, Set<string>>();
  for (const claude of claudeProcesses) {
    for (const ancestorPid of claude.ancestorPids) {
      if (claudePids.has(ancestorPid)) {
        break;
      }
      const claimingSessionIds = claimingSessionIdsByPid.get(ancestorPid) ?? new Set<string>();
      claimingSessionIds.add(claude.sessionId);
      claimingSessionIdsByPid.set(ancestorPid, claimingSessionIds);
    }
  }
  const sessionIdByPid = new Map<number, string>();
  for (const claude of claudeProcesses) {
    sessionIdByPid.set(claude.pid, claude.sessionId);
  }
  for (const claude of claudeProcesses) {
    for (const ancestorPid of claude.ancestorPids) {
      const isSharedAncestor = (claimingSessionIdsByPid.get(ancestorPid)?.size ?? 0) > 1;
      if (isSharedAncestor || claudePids.has(ancestorPid)) {
        break;
      }
      sessionIdByPid.set(ancestorPid, claude.sessionId);
    }
  }
  return sessionIdByPid;
}
