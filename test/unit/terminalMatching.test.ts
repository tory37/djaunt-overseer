import { describe, expect, it } from "vitest";
import { matchTerminal, TerminalMatchInput, TerminalMatchState } from "../../src/terminalMatching";

const TERMINAL_PID = 14772;

function terminalState(overrides: Partial<TerminalMatchState> = {}): TerminalMatchState {
  return {
    terminalPid: TERMINAL_PID,
    envSessionId: undefined,
    adoptedSessionId: undefined,
    claudePid: undefined,
    isReleasable: false,
    ...overrides,
  };
}

function matchInput(liveClaudePids: Record<string, number>, alivePids: number[], shellPids: Record<string, number> = {}): TerminalMatchInput {
  return {
    liveClaudePidBySessionId: new Map(Object.entries(liveClaudePids)),
    sessionIdByTerminalPid: new Map(Object.entries(liveClaudePids).map(([sessionId]) => [TERMINAL_PID, sessionId])),
    shellPidsBySessionId: shellPids,
    isPidAlive: (pid) => alivePids.includes(pid),
  };
}

describe("matchTerminal", () => {
  it("adopts a revived terminal for the Claude under it, with that Claude's pid", () => {
    const result = matchTerminal(terminalState(), matchInput({ a: 100 }, [100]));
    expect(result.isAdopted).toBe(true);
    expect(result.tracking).toEqual({ adoptedSessionId: "a", claudePid: 100, isReleasable: true });
  });

  it("adopts a plain shell by its saved pid, never releasable", () => {
    const result = matchTerminal(terminalState(), matchInput({}, [], { shell: TERMINAL_PID }));
    expect(result.tracking).toEqual({ adoptedSessionId: "shell", claudePid: undefined, isReleasable: false });
  });

  it("adopts the Claude under a terminal whose pid reuses a stale saved shell pid", () => {
    const result = matchTerminal(terminalState(), matchInput({ a: TERMINAL_PID }, [TERMINAL_PID], { shell: TERMINAL_PID }));
    expect(result.tracking).toEqual({ adoptedSessionId: "a", claudePid: TERMINAL_PID, isReleasable: true });
  });

  it("follows /clear when the same Claude pid reports a new session", () => {
    const adopted = terminalState({ adoptedSessionId: "a", claudePid: 100, isReleasable: true });
    const result = matchTerminal(adopted, matchInput({ b: 100 }, [100]));
    expect(result.sessionSwitch).toEqual({ fromSessionId: "a", toSessionId: "b" });
    expect(result.tracking.adoptedSessionId).toBe("b");
  });

  it("never switches after an exit and a quick relaunch; it lets go and adopts the new Claude", () => {
    const adopted = terminalState({ adoptedSessionId: "a", claudePid: 100, isReleasable: true });
    const result = matchTerminal(adopted, matchInput({ b: 200 }, [200]));
    expect(result.sessionSwitch).toBeUndefined();
    expect(result.isReleased).toBe(true);
    expect(result.tracking).toEqual({ adoptedSessionId: "b", claudePid: 200, isReleasable: true });
  });

  it("waits while the old Claude is still alive under a new pid", () => {
    const adopted = terminalState({ adoptedSessionId: "a", claudePid: 100, isReleasable: true });
    const result = matchTerminal(adopted, matchInput({ b: 200 }, [100, 200]));
    expect(result.sessionSwitch).toBeUndefined();
    expect(result.isReleased).toBe(false);
    expect(result.tracking.adoptedSessionId).toBe("a");
  });

  it("keeps an adoption through a gap in the live list", () => {
    const adopted = terminalState({ adoptedSessionId: "a", claudePid: 100, isReleasable: true });
    const result = matchTerminal(adopted, matchInput({}, [100]));
    expect(result.isReleased).toBe(false);
    expect(result.tracking.adoptedSessionId).toBe("a");
  });

  it("lets go of an adoption once its Claude process is gone", () => {
    const adopted = terminalState({ adoptedSessionId: "a", claudePid: 100, isReleasable: true });
    const result = matchTerminal(adopted, matchInput({}, []));
    expect(result.isReleased).toBe(true);
    expect(result.tracking.adoptedSessionId).toBeUndefined();
  });

  it("never releases a terminal Overseer launched with its session in the env", () => {
    const launched = terminalState({ envSessionId: "a", claudePid: 100 });
    const result = matchTerminal(launched, matchInput({}, []));
    expect(result.isReleased).toBe(false);
    expect(result.tracking).toEqual({ adoptedSessionId: undefined, claudePid: undefined, isReleasable: false });
  });

  it("records the Claude pid of a launched terminal, then follows its /clear", () => {
    const launched = terminalState({ envSessionId: "a" });
    const recorded = matchTerminal(launched, matchInput({ a: 100 }, [100]));
    expect(recorded.tracking.claudePid).toBe(100);
    const cleared = matchTerminal({ ...launched, ...recorded.tracking }, matchInput({ b: 100 }, [100]));
    expect(cleared.sessionSwitch).toEqual({ fromSessionId: "a", toSessionId: "b" });
  });

  it("skips a plain shell's session even when a Claude runs under it", () => {
    const shell = terminalState({ envSessionId: "shell" });
    const input = { ...matchInput({ b: 100 }, [100]), shellPidsBySessionId: { shell: 999 } };
    expect(matchTerminal(shell, input).sessionSwitch).toBeUndefined();
  });
});
