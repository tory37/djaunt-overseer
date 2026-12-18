import { describe, expect, it } from "vitest";
import {
  CODEX_MODELS,
  codexSessionStartMs,
  isCodexSessionId,
  launchOfCodexSession,
  newCodexSessionCommand,
  resumeCodexCommand,
  withoutCodexSessions,
} from "../../src/codexLaunch";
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

describe("newCodexSessionCommand", () => {
  it("starts codex with each offered model", () => {
    expect(CODEX_MODELS.map(newCodexSessionCommand)).toEqual(["codex -m gpt-6-luna", "codex -m gpt-6.3-astra"]);
  });

  it("refuses a model name that would reach the shell as more than a name", () => {
    expect(newCodexSessionCommand("gpt; rm -rf ~")).toBeUndefined();
  });
});

describe("launchOfCodexSession", () => {
  const sessionStartMs = codexSessionStartMs(CODEX_ID)!;

  it("reads the start time from a UUIDv7 session id", () => {
    expect(new Date(sessionStartMs).toISOString()).toBe("2026-12-18T01:36:50.260Z");
    expect(codexSessionStartMs("6f9619ff-8b86-4011-b42d-00c04fc964ff")).toBeUndefined();
  });

  it("ties a session to the latest launch in its folder before it started", () => {
    const launches = [
      { name: "older", cwd: "D:\\Code\\repo", launchedAtMs: sessionStartMs - 120_000 },
      { name: "newer", cwd: "d:/code/repo/", launchedAtMs: sessionStartMs - 5_000 },
      { name: "after", cwd: "D:\\Code\\repo", launchedAtMs: sessionStartMs + 5_000 },
      { name: "elsewhere", cwd: "D:\\Code\\other", launchedAtMs: sessionStartMs - 1_000 },
    ];

    expect(launchOfCodexSession(launches, { sessionId: CODEX_ID, cwd: "D:\\Code\\repo" })?.name).toBe("newer");
  });

  it("ignores a launch long before the session", () => {
    const staleLaunch = [{ cwd: "/repo", launchedAtMs: sessionStartMs - 60 * 60_000 }];

    expect(launchOfCodexSession(staleLaunch, { sessionId: CODEX_ID, cwd: "/repo" })).toBeUndefined();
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
