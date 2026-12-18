import { describe, expect, it } from "vitest";
import {
  codexSessionStartMs,
  isCodexSessionId,
  launchOfCodexSession,
  NEW_CODEX_SESSION_COMMAND,
  pairCodexLaunches,
  resumeCodexCommand,
  withoutNonClaudeSessions,
} from "../../src/codexLaunch";
import { sessionContextValue } from "../../src/cliSessions";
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

describe("NEW_CODEX_SESSION_COMMAND", () => {
  it("starts codex on its default model", () => {
    expect(NEW_CODEX_SESSION_COMMAND).toBe("codex");
  });
});

describe("launchOfCodexSession", () => {
  const sessionStartMs = codexSessionStartMs(CODEX_ID)!;

  it("reads the start time from a UUIDv7 session id", () => {
    expect(new Date(sessionStartMs).toISOString()).toBe("2026-12-18T01:36:50.260Z");
    expect(codexSessionStartMs("6f9619ff-8b86-4011-b42d-00c04fc964ff")).toBeUndefined();
  });

  it("ties a session to the oldest launch in its folder before it started", () => {
    const launches = [
      { name: "older", cwd: "D:\\Code\\repo", launchedAtMs: sessionStartMs - 120_000 },
      { name: "newer", cwd: "d:/code/repo/", launchedAtMs: sessionStartMs - 5_000 },
      { name: "after", cwd: "D:\\Code\\repo", launchedAtMs: sessionStartMs + 5_000 },
      { name: "elsewhere", cwd: "D:\\Code\\other", launchedAtMs: sessionStartMs - 1_000 },
    ];

    expect(launchOfCodexSession(launches, { sessionId: CODEX_ID, cwd: "D:\\Code\\repo" })?.name).toBe("older");
  });

  it("ignores a launch long before the session", () => {
    const staleLaunch = [{ cwd: "/repo", launchedAtMs: sessionStartMs - 60 * 60_000 }];

    expect(launchOfCodexSession(staleLaunch, { sessionId: CODEX_ID, cwd: "/repo" })).toBeUndefined();
  });

  it("never ties a launch to an exec run", () => {
    const launch = [{ cwd: "/repo", launchedAtMs: sessionStartMs - 5_000 }];

    expect(launchOfCodexSession(launch, { sessionId: CODEX_ID, cwd: "/repo", isExecRun: true })).toBeUndefined();
    expect(launchOfCodexSession(launch, { sessionId: CODEX_ID, cwd: "/repo" })).toBe(launch[0]);
  });

  it("ties a launch to a session on any model, since the model is picked inside the session", () => {
    const launch = [{ cwd: "/repo", launchedAtMs: sessionStartMs - 5_000 }];
    const sessionOnSwitchedModel = { sessionId: CODEX_ID, cwd: "/repo", model: "gpt-6.3-astra" };

    expect(launchOfCodexSession(launch, sessionOnSwitchedModel)).toBe(launch[0]);
  });
});

describe("pairCodexLaunches", () => {
  const firstSessionId = "01a286cb-7454-7061-a506-da49d62d2de1";
  const secondSessionId = "01a286cb-9000-7061-a506-da49d62d2de1";
  const firstStartMs = codexSessionStartMs(firstSessionId)!;

  it("keeps a busy exec run in the same folder from taking the launch", () => {
    const launch = { name: "launch", cwd: "/repo", launchedAtMs: firstStartMs - 5_000 };
    const execRun = { sessionId: firstSessionId, cwd: "/repo", isExecRun: true };
    const interactive = { sessionId: secondSessionId, cwd: "/repo", isExecRun: false };

    const pairs = pairCodexLaunches([launch], [execRun, interactive]);

    expect(pairs.map((pair) => [pair.launch.name, pair.codexSession.sessionId])).toEqual([["launch", secondSessionId]]);
  });

  it("gives two launches in one folder each their own session in start order", () => {
    const launches = [
      { name: "second", cwd: "/repo", launchedAtMs: firstStartMs - 2_000 },
      { name: "first", cwd: "/repo", launchedAtMs: firstStartMs - 9_000 },
    ];
    const sessions = [
      { sessionId: secondSessionId, cwd: "/repo" },
      { sessionId: firstSessionId, cwd: "/repo" },
    ];

    const pairs = pairCodexLaunches(launches, sessions);

    expect(pairs.map((pair) => [pair.launch.name, pair.codexSession.sessionId])).toEqual([
      ["first", firstSessionId],
      ["second", secondSessionId],
    ]);
  });
});

describe("withoutNonClaudeSessions", () => {
  it("keeps Claude-only actions off Codex sessions", () => {
    const liveSessions = new Map([
      [CODEX_ID, liveSession(CODEX_ID, "codex")],
      ["claude-1", liveSession("claude-1", "interactive")],
    ]);
    const targets = [{ sessionId: CODEX_ID }, { sessionId: "claude-1" }, { sessionId: "suspended-claude" }];

    expect(withoutNonClaudeSessions(targets, (sessionId) => liveSessions.get(sessionId)?.kind === "codex")).toEqual([
      { sessionId: "claude-1" },
      { sessionId: "suspended-claude" },
    ]);
  });
});

describe("sessionContextValue", () => {
  it("gives Codex and Antigravity rows a prefix no Claude row menu matches", () => {
    expect(sessionContextValue("working", false, "codex")).toBe("codexSession.working");
    expect(sessionContextValue("working", false, "antigravity")).toBe("agySession.working");
    expect(sessionContextValue("running", true, "interactive")).toBe("session.running.titleLocked");
    expect(sessionContextValue("running", false, undefined)).toBe("session.running");
    expect(/^session\./.test(sessionContextValue("elsewhere", false, "codex"))).toBe(false);
  });
});
