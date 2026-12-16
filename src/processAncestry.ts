export const MAX_ANCESTOR_DEPTH = 3;
const LAUNCH_SHELL_PROCESS_NAME = "bash.exe";

export interface ProcessEntry {
  parentPid: number;
  createdMs: number;
  name: string;
}

export interface ClaudeProcess {
  sessionId: string;
  pid: number;
  ancestorPids: number[];
}

// Parses lines of "<pid> <parent pid> <created ms> <name>"; lines that don't parse are skipped.
export function parseProcessTable(processTableText: string): Map<number, ProcessEntry> {
  const processesByPid = new Map<number, ProcessEntry>();
  for (const line of processTableText.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line);
    if (match !== null) {
      processesByPid.set(Number(match[1]), { parentPid: Number(match[2]), createdMs: Number(match[3]), name: match[4] });
    }
  }
  return processesByPid;
}

// Overseer's Windows terminal is Git Bash running bash running claude, so only bash parents can be its terminal.
// Windows keeps a dead parent's pid, so a parent created after its child is a reused pid and ends the walk.
export function launchShellPidsOf(processesByPid: Map<number, ProcessEntry>, pid: number, maxDepth = MAX_ANCESTOR_DEPTH): number[] {
  const launchShellPids: number[] = [];
  const seenPids = new Set([pid]);
  let child = processesByPid.get(pid);
  while (child !== undefined && launchShellPids.length < maxDepth) {
    const parentPid = child.parentPid;
    const parent = processesByPid.get(parentPid);
    const isReusedPid = parent !== undefined && child.createdMs > 0 && parent.createdMs > child.createdMs;
    if (parent === undefined || seenPids.has(parentPid) || isReusedPid || parent.name.toLowerCase() !== LAUNCH_SHELL_PROCESS_NAME) {
      break;
    }
    launchShellPids.push(parentPid);
    seenPids.add(parentPid);
    child = parent;
  }
  return launchShellPids;
}

// A pid that is Claude's own always maps to its session. An ancestor maps only while one session claims it;
// a shared ancestor and everything above it are left out, so a terminal never matches two sessions.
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
