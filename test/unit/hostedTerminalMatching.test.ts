import { describe, expect, it } from "vitest";
import { HostedSession } from "../../host/src/protocol";
import { matchHostedTerminals } from "../../src/hostedTerminalMatching";
import { sessionIdsByTerminalPid } from "../../src/processAncestry";
import { matchTerminal, TerminalMatchResult, TerminalMatchState } from "../../src/terminalMatching";

const TAB_PID = 500;
const CLIENT_PID = 502;
const HOSTED_SHELL_PID = 100;
const CLAUDE_PID = 102;
const CLIENT_ANCESTORS = new Map([[CLIENT_PID, [501, TAB_PID]]]);
const NO_OTHER_CLI = () => undefined;

function hosted(changes: Partial<HostedSession> = {}): HostedSession {
  return { sessionId: "launched", launchId: "launched", startedAtMs: 1, pid: HOSTED_SHELL_PID, cwd: "/work", clientPids: [CLIENT_PID], cols: 80, rows: 24, ...changes };
}

function claudeUnderHost(sessionId: string): Map<number, string> {
  return sessionIdsByTerminalPid([{ sessionId, pid: CLAUDE_PID, ancestorPids: [101, HOSTED_SHELL_PID] }]);
}

describe("matchHostedTerminals", () => {
  it("maps an attach client and the shells that launched it to the Claude session the host runs", () => {
    const { claudeSessionIdByTerminalPid } = matchHostedTerminals([hosted()], CLIENT_ANCESTORS, claudeUnderHost("a"), NO_OTHER_CLI);
    expect(claudeSessionIdByTerminalPid).toEqual(new Map([[CLIENT_PID, "a"], [501, "a"], [TAB_PID, "a"]]));
  });

  it("maps every client of a session, also one with no known ancestors", () => {
    const session = hosted({ clientPids: [CLIENT_PID, 900] });
    const { claudeSessionIdByTerminalPid } = matchHostedTerminals([session], CLIENT_ANCESTORS, claudeUnderHost("a"), NO_OTHER_CLI);
    expect(claudeSessionIdByTerminalPid.get(TAB_PID)).toBe("a");
    expect(claudeSessionIdByTerminalPid.get(900)).toBe("a");
  });

  it("leaves out a shell that launched clients of two sessions", () => {
    const sessions = [hosted(), hosted({ sessionId: "other", pid: 200, clientPids: [503] })];
    const ancestors = new Map([...CLIENT_ANCESTORS, [503, [TAB_PID]]]);
    const claudeSessions = new Map([...claudeUnderHost("a"), [200, "b"]]);
    const { claudeSessionIdByTerminalPid } = matchHostedTerminals(sessions, ancestors, claudeSessions, NO_OTHER_CLI);
    expect(claudeSessionIdByTerminalPid.has(TAB_PID)).toBe(false);
    expect(claudeSessionIdByTerminalPid.get(503)).toBe("b");
  });

  it("maps nothing while no live Claude is known under the host's session", () => {
    const matches = matchHostedTerminals([hosted()], CLIENT_ANCESTORS, new Map(), (sessionId) => sessionId);
    expect(matches.claudeSessionIdByTerminalPid.size).toBe(0);
    expect(matches.otherCliSessionIdByTerminalPid.size).toBe(0);
  });

  it.each(["codex", "agy"])("maps a %s tab through the session its launch was paired with", (cli) => {
    const session = hosted({ sessionId: "cli-launch-1", cli });
    const pairedSessions: Record<string, string> = { "cli-launch-1": "conversation" };
    const matches = matchHostedTerminals([session], CLIENT_ANCESTORS, new Map(), (sessionId) => pairedSessions[sessionId]);
    expect(matches.otherCliSessionIdByTerminalPid.get(TAB_PID)).toBe("conversation");
    expect(matches.claudeSessionIdByTerminalPid.size).toBe(0);
  });
});

describe("a hosted tab over time", () => {
  function pass(state: Partial<TerminalMatchState>, liveSessionId: string, tabPid = TAB_PID, clientPid = CLIENT_PID): TerminalMatchResult {
    const claudeSessionIdByPid = claudeUnderHost(liveSessionId);
    const ancestors = new Map([[clientPid, [tabPid]]]);
    const { claudeSessionIdByTerminalPid } = matchHostedTerminals(
      [hosted({ clientPids: [clientPid] })],
      ancestors,
      claudeSessionIdByPid,
      NO_OTHER_CLI,
    );
    return matchTerminal(
      { terminalPid: tabPid, envSessionId: undefined, adoptedSessionId: undefined, claudePid: undefined, isReleasable: false, ...state },
      {
        liveClaudePidBySessionId: new Map([[liveSessionId, CLAUDE_PID]]),
        sessionIdByTerminalPid: new Map([...claudeSessionIdByTerminalPid, ...claudeSessionIdByPid]),
        shellPidsBySessionId: {},
        isPidAlive: (pid) => pid === CLAUDE_PID,
      },
    );
  }

  it("follows /clear, where the same Claude pid reports a new session", () => {
    const beforeClear = pass({ envSessionId: "a" }, "a");
    const afterClear = pass({ envSessionId: "a", ...beforeClear.tracking }, "b");
    expect(afterClear.sessionSwitch).toEqual({ fromSessionId: "a", toSessionId: "b" });
  });

  it("adopts the session after a reload, when the tab has a new client, a new pid and no env", () => {
    const afterReload = pass({}, "b", 700, 702);
    expect(afterReload.isAdopted).toBe(true);
    expect(afterReload.tracking).toMatchObject({ adoptedSessionId: "b", claudePid: CLAUDE_PID });
  });

  it("names a Claude session by the host's id until Claude's own list has it", () => {
    const matches = matchHostedTerminals([hosted({ cli: "claude" })], CLIENT_ANCESTORS, new Map(), NO_OTHER_CLI);
    expect([...matches.unlistedClaudeSessionIdByTerminalPid.values()]).toContain("launched");
    const listed = matchHostedTerminals([hosted({ cli: "claude" })], CLIENT_ANCESTORS, claudeUnderHost("a"), NO_OTHER_CLI);
    expect(listed.unlistedClaudeSessionIdByTerminalPid.size).toBe(0);
  });
});
