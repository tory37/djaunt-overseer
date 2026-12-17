export interface SessionSwitch {
  fromSessionId: string;
  toSessionId: string;
}

export interface TerminalTracking {
  adoptedSessionId: string | undefined;
  claudePid: number | undefined;
  isReleasable: boolean;
}

export interface TerminalMatchState extends TerminalTracking {
  terminalPid: number | undefined;
  envSessionId: string | undefined;
}

export interface TerminalMatchInput {
  liveClaudePidBySessionId: Map<string, number>;
  sessionIdByTerminalPid: Map<number, string>;
  shellPidsBySessionId: Record<string, number | undefined>;
  isPidAlive: (pid: number) => boolean;
}

export interface TerminalMatchResult {
  tracking: TerminalTracking;
  sessionSwitch: SessionSwitch | undefined;
  isAdopted: boolean;
  isReleased: boolean;
}

// A switch is followed only when the same Claude process reports a new session (/clear, /resume).
// A Claude adoption is let go only once its process is gone, so a gap in the live list keeps it.
export function matchTerminal(state: TerminalMatchState, input: TerminalMatchInput): TerminalMatchResult {
  let tracking: TerminalTracking = { adoptedSessionId: state.adoptedSessionId, claudePid: state.claudePid, isReleasable: state.isReleasable };
  let isReleased = false;
  if (tracking.claudePid !== undefined && !input.isPidAlive(tracking.claudePid)) {
    isReleased = tracking.isReleasable;
    tracking = isReleased
      ? { adoptedSessionId: undefined, claudePid: undefined, isReleasable: false }
      : { ...tracking, claudePid: undefined };
  }
  const unchanged = (): TerminalMatchResult => ({ tracking, sessionSwitch: undefined, isAdopted: false, isReleased });
  const terminalPid = state.terminalPid;
  if (terminalPid === undefined) {
    return unchanged();
  }
  const claudeSessionIdHere = input.sessionIdByTerminalPid.get(terminalPid);
  const currentSessionId = tracking.adoptedSessionId ?? state.envSessionId;

  if (currentSessionId === undefined) {
    const isClaudePid = [...input.liveClaudePidBySessionId.values()].includes(terminalPid);
    const shellSessionId = isClaudePid ? undefined : Object.keys(input.shellPidsBySessionId).find(
      (sessionId) => input.shellPidsBySessionId[sessionId] === terminalPid,
    );
    if (shellSessionId !== undefined) {
      tracking = { adoptedSessionId: shellSessionId, claudePid: undefined, isReleasable: false };
      return { tracking, sessionSwitch: undefined, isAdopted: true, isReleased };
    }
    if (claudeSessionIdHere !== undefined) {
      const claudePid = input.liveClaudePidBySessionId.get(claudeSessionIdHere);
      tracking = { adoptedSessionId: claudeSessionIdHere, claudePid, isReleasable: true };
      return { tracking, sessionSwitch: undefined, isAdopted: true, isReleased };
    }
    return unchanged();
  }
  if (currentSessionId in input.shellPidsBySessionId) {
    return unchanged();
  }
  if (claudeSessionIdHere === currentSessionId && tracking.claudePid === undefined) {
    tracking = { ...tracking, claudePid: input.liveClaudePidBySessionId.get(currentSessionId) };
  }
  if (claudeSessionIdHere === undefined || claudeSessionIdHere === currentSessionId) {
    return unchanged();
  }
  const claudePidHere = input.liveClaudePidBySessionId.get(claudeSessionIdHere);
  const isSameClaudeProcess = tracking.claudePid !== undefined && tracking.claudePid === claudePidHere;
  // An Overseer-launched terminal first seen under another session id is followed once, as before pids were tracked.
  const isUntrackedLaunch =
    tracking.claudePid === undefined &&
    !tracking.isReleasable &&
    !input.liveClaudePidBySessionId.has(currentSessionId);
  if (!isSameClaudeProcess && !isUntrackedLaunch) {
    return unchanged();
  }
  tracking = { ...tracking, adoptedSessionId: claudeSessionIdHere, claudePid: claudePidHere };
  return {
    tracking,
    sessionSwitch: { fromSessionId: currentSessionId, toSessionId: claudeSessionIdHere },
    isAdopted: false,
    isReleased,
  };
}
