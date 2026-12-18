import { describe, expect, it } from "vitest";
import { isCodexSessionId, resumeCodexCommand, withoutCodexSessions } from "../../src/codexLaunch";
import { sessionContextValue } from "../../src/codexRollout";
import { LiveSession } from "../../src/liveParse";

const CODEX_ID = "01a286cb-7454-7061-a506-da49d62d2de1";

function liveSession(sessionId: string, kind: string): LiveSession {
  return {
    sessionId,
    agentId: undefined,
    pid: undefined,
    kind,
    status: "idle",
    isWaitingWithBackgroundShell: false,
    hasBackgroundShell: false,
    name: undefined,
    cwd: "/repo",
    processCount: 1,
  };
}

describe("resumeCodexCommand", () => {
  it("resumes a Codex session by its id", () => {
    expect(resumeCodexCommand(CODEX_ID)).toBe(`codex resume ${CODEX_ID}`);
  });

  it("refuses anything that is not a session id, since it reaches the shell", () => {
    expect(resumeCodexCommand("x; rm -rf ~")).toBeUndefined();
    expect(isCodexSessionId("")).toBe(false);
  });
});

describe("withoutCodexSessions", () => {
  it("keeps Claude-only actions off Codex sessions", () => {
    const liveSessions = new Map([
      [CODEX_ID, liveSession(CODEX_ID, "codex")],
      ["claude-1", liveSession("claude-1", "interactive")],
    ]);
    const targets = [{ sessionId: CODEX_ID }, { sessionId: "claude-1" }, { sessionId: "suspended-claude" }];

    expect(withoutCodexSessions(targets, (sessionId) => liveSessions.get(sessionId))).toEqual([
      { sessionId: "claude-1" },
      { sessionId: "suspended-claude" },
    ]);
  });
});

describe("sessionContextValue", () => {
  it("gives Codex rows a prefix no Claude row menu matches", () => {
    expect(sessionContextValue("working", false, true)).toBe("codexSession.working");
    expect(sessionContextValue("running", true, false)).toBe("session.running.titleLocked");
    expect(/^session\./.test(sessionContextValue("elsewhere", false, true))).toBe(false);
  });
});
