import { describe, expect, it } from "vitest";
import { launchShellPidsOf, parseProcessTable, ProcessEntry, sessionIdsByTerminalPid } from "../../src/processAncestry";

function processTable(rows: Array<[pid: number, parentPid: number, createdMs: number, name: string]>): Map<number, ProcessEntry> {
  return new Map(rows.map(([pid, parentPid, createdMs, name]) => [pid, { parentPid, createdMs, name }]));
}

describe("parseProcessTable", () => {
  it("reads pid, parent pid, creation time, and name", () => {
    const processesByPid = parseProcessTable("28472 28056 300 claude.exe\r\n4 0 0 System Idle Process\n");
    expect(processesByPid.get(28472)).toEqual({ parentPid: 28056, createdMs: 300, name: "claude.exe" });
    expect(processesByPid.get(4)).toEqual({ parentPid: 0, createdMs: 0, name: "System Idle Process" });
  });

  it("skips lines that don't parse", () => {
    const processesByPid = parseProcessTable("ProcessId ParentProcessId\n\n12 abc 1 x.exe\n5 4 1\nwarning: x");
    expect(processesByPid.size).toBe(0);
  });
});

describe("launchShellPidsOf", () => {
  const overseerLaunch = processTable([
    [28472, 28056, 300, "claude.exe"],
    [28056, 14772, 200, "bash.exe"],
    [14772, 1460, 100, "bash.exe"],
    [1460, 1, 50, "Code.exe"],
  ]);

  it("walks the bash parents of Overseer's Git Bash launch", () => {
    expect(launchShellPidsOf(overseerLaunch, 28472)).toEqual([28056, 14772]);
    expect(launchShellPidsOf(overseerLaunch, 28472, 1)).toEqual([28056]);
  });

  it("skips a claude a user started in another shell", () => {
    const byHand = processTable([
      [500, 400, 300, "claude.exe"],
      [400, 1460, 200, "pwsh.exe"],
    ]);
    expect(launchShellPidsOf(byHand, 500)).toEqual([]);
  });

  it("stops at a missing parent, an unknown pid, or a cycle", () => {
    expect(launchShellPidsOf(processTable([[10, 99, 5, "claude.exe"]]), 10)).toEqual([]);
    expect(launchShellPidsOf(overseerLaunch, 4242)).toEqual([]);
    const cyclic = processTable([
      [10, 20, 5, "bash.exe"],
      [20, 10, 1, "bash.exe"],
    ]);
    expect(launchShellPidsOf(cyclic, 10)).toEqual([20]);
  });

  it("stops at a parent pid reused by a process created after its child", () => {
    const reused = processTable([
      [28472, 28056, 300, "claude.exe"],
      [28056, 14772, 200, "bash.exe"],
      [14772, 1460, 900, "bash.exe"],
    ]);
    expect(launchShellPidsOf(reused, 28472)).toEqual([28056]);
  });

  it("keeps walking when a creation time is unknown", () => {
    const unknownTimes = processTable([
      [3, 2, 0, "claude.exe"],
      [2, 1, 0, "bash.exe"],
    ]);
    expect(launchShellPidsOf(unknownTimes, 3)).toEqual([2]);
  });
});

describe("sessionIdsByTerminalPid", () => {
  it("maps Claude's pid and its own ancestors to its session", () => {
    const sessionIdByPid = sessionIdsByTerminalPid([{ sessionId: "a", pid: 28472, ancestorPids: [28056, 14772, 9000] }]);
    expect(sessionIdByPid.get(28472)).toBe("a");
    expect(sessionIdByPid.get(14772)).toBe("a");
    expect(sessionIdByPid.get(9000)).toBe("a");
  });

  it("leaves out an ancestor two sessions share, and everything above it", () => {
    const sessionIdByPid = sessionIdsByTerminalPid([
      { sessionId: "a", pid: 101, ancestorPids: [102, 103, 9000] },
      { sessionId: "b", pid: 201, ancestorPids: [202, 9000, 1] },
    ]);
    expect(sessionIdByPid.get(103)).toBe("a");
    expect(sessionIdByPid.get(202)).toBe("b");
    expect(sessionIdByPid.has(9000)).toBe(false);
    expect(sessionIdByPid.has(1)).toBe(false);
  });

  it("keeps a Claude pid for its own session when it is another session's ancestor", () => {
    const sessionIdByPid = sessionIdsByTerminalPid([
      { sessionId: "child", pid: 301, ancestorPids: [101, 102] },
      { sessionId: "parent", pid: 101, ancestorPids: [102] },
    ]);
    expect(sessionIdByPid.get(301)).toBe("child");
    expect(sessionIdByPid.get(101)).toBe("parent");
    expect(sessionIdByPid.get(102)).toBe("parent");
  });
});
