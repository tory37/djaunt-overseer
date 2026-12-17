import { describe, expect, it } from "vitest";
import { paneRunningPid, parseParentPids, parseTmuxPanes, parseTty, pidChainOf, tmuxAttachCommand } from "../../src/processLocation";

describe("parseParentPids", () => {
  it("reads pid and parent pid", () => {
    const parentPidByPid = parseParentPids("    1     0\n68989  2022\r\n 2022 1500\n");
    expect(parentPidByPid.get(1)).toBe(0);
    expect(parentPidByPid.get(68989)).toBe(2022);
    expect(parentPidByPid.get(2022)).toBe(1500);
  });

  it("skips lines that don't parse", () => {
    expect(parseParentPids("PID PPID\n\n12 abc\n5 4 3\nwarning").size).toBe(0);
  });
});

describe("pidChainOf", () => {
  const parentPidByPid = new Map([
    [400, 300],
    [300, 200],
    [200, 100],
    [100, 1],
    [1, 0],
  ]);

  it("starts with the pid and walks its parents", () => {
    expect(pidChainOf(parentPidByPid, 400)).toEqual([400, 300, 200, 100]);
    expect(pidChainOf(parentPidByPid, 400, 1)).toEqual([400, 300]);
  });

  it("stops at a missing parent or an unknown pid", () => {
    expect(pidChainOf(parentPidByPid, 1)).toEqual([1]);
    expect(pidChainOf(new Map([[10, 99]]), 10)).toEqual([10]);
    expect(pidChainOf(parentPidByPid, 4242)).toEqual([4242]);
  });

  it("stops at a parent cycle", () => {
    const cyclic = new Map([
      [10, 20],
      [20, 10],
    ]);
    expect(pidChainOf(cyclic, 10)).toEqual([10, 20]);
  });
});

describe("parseTmuxPanes", () => {
  it("reads pane pid, pane id, and session id", () => {
    expect(parseTmuxPanes("42818 %0 $0\n42824 %12 $3\n")).toEqual([
      { panePid: 42818, paneId: "%0", sessionId: "$0" },
      { panePid: 42824, paneId: "%12", sessionId: "$3" },
    ]);
  });

  it("skips lines whose ids are not tmux's own forms", () => {
    expect(parseTmuxPanes("no server running\n1 %0 main\n2 0 $0\n3 %1; $0\nabc %2 $0\n")).toEqual([]);
  });
});

describe("paneRunningPid", () => {
  const panes = [
    { panePid: 500, paneId: "%1", sessionId: "$0" },
    { panePid: 300, paneId: "%2", sessionId: "$1" },
  ];

  it("picks the pane whose first process is the pid or its nearest parent", () => {
    expect(paneRunningPid(panes, [300, 200])?.paneId).toBe("%2");
    expect(paneRunningPid(panes, [700, 500, 300])?.paneId).toBe("%1");
  });

  it("finds nothing when no pane is in the chain", () => {
    expect(paneRunningPid(panes, [400, 200])).toBeUndefined();
    expect(paneRunningPid([], [300])).toBeUndefined();
  });
});

describe("tmuxAttachCommand", () => {
  it("attaches to the pane's session, then selects its window and pane", () => {
    expect(tmuxAttachCommand({ panePid: 1, paneId: "%3", sessionId: "$1" })).toBe(
      "env -u TMUX tmux attach-session -t '$1' ';' select-window -t '%3' ';' select-pane -t '%3'",
    );
  });

  it("refuses ids that are not tmux's own forms", () => {
    expect(tmuxAttachCommand({ panePid: 1, paneId: "%3; rm -rf ~", sessionId: "$1" })).toBeUndefined();
    expect(tmuxAttachCommand({ panePid: 1, paneId: "%3", sessionId: "main" })).toBeUndefined();
  });
});

describe("parseTty", () => {
  it("reads the tty name", () => {
    expect(parseTty("ttys003\n")).toBe("ttys003");
  });

  it("treats macOS and Linux no-tty markers and empty output as no tty", () => {
    expect(parseTty("??\n")).toBeUndefined();
    expect(parseTty("?\n")).toBeUndefined();
    expect(parseTty("")).toBeUndefined();
  });
});
