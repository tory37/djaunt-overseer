import { describe, expect, it } from "vitest";
import { ancestorPidsOf, parseProcessTable, sessionIdsByTerminalPid } from "../../src/processAncestry";

describe("parseProcessTable", () => {
  it("reads pid and parent pid pairs", () => {
    const parentPidByPid = parseProcessTable("28472 28056\r\n28056 14772\n14772 9000\n");
    expect([...parentPidByPid]).toEqual([
      [28472, 28056],
      [28056, 14772],
      [14772, 9000],
    ]);
  });

  it("skips lines that don't parse", () => {
    const parentPidByPid = parseProcessTable("ProcessId ParentProcessId\n\n12 abc\n  5 4  \nwarning: x");
    expect([...parentPidByPid]).toEqual([[5, 4]]);
  });
});

describe("ancestorPidsOf", () => {
  const parentPidByPid = new Map([
    [28472, 28056],
    [28056, 14772],
    [14772, 9000],
    [9000, 1],
    [1, 0],
  ]);

  it("walks up to the max depth", () => {
    expect(ancestorPidsOf(parentPidByPid, 28472)).toEqual([28056, 14772, 9000]);
    expect(ancestorPidsOf(parentPidByPid, 28472, 1)).toEqual([28056]);
  });

  it("stops at a missing parent or pid 0", () => {
    expect(ancestorPidsOf(parentPidByPid, 9000)).toEqual([1]);
    expect(ancestorPidsOf(parentPidByPid, 4242)).toEqual([]);
  });

  it("stops on a cycle", () => {
    const cyclic = new Map([
      [10, 20],
      [20, 10],
    ]);
    expect(ancestorPidsOf(cyclic, 10)).toEqual([20]);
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
