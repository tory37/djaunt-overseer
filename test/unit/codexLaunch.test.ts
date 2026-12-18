import { describe, expect, it } from "vitest";
import {
  CODEX_MODELS,
  codexSessionStartMs,
  isCodexSessionId,
  launchOfCodexSession,
  newCodexSessionCommand,
  pairCodexLaunches,
  resumeCodexCommand,
  withoutCodexSessions,
} from "../../src/codexLaunch";
import { sessionContextValue } from "../../src/codexRollout";
import { LiveSession } from "../../src/liveParse";

const CODEX_ID = "01a286cb-7454-7061-a506-da49d62d2de1";
const LUNA = "gpt-6-luna";
const ASTRA = "gpt-6.3-astra";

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

  it("ties a session to the oldest launch in its folder before it started", () => {
    const launches = [
      { name: "older", cwd: "D:\\Code\\repo", model: LUNA, launchedAtMs: sessionStartMs - 120_000 },
      { name: "newer", cwd: "d:/code/repo/", model: LUNA, launchedAtMs: sessionStartMs - 5_000 },
      { name: "after", cwd: "D:\\Code\\repo", model: LUNA, launchedAtMs: sessionStartMs + 5_000 },
      { name: "elsewhere", cwd: "D:\\Code\\other", model: LUNA, launchedAtMs: sessionStartMs - 1_000 },
    ];

    expect(launchOfCodexSession(launches, { sessionId: CODEX_ID, cwd: "D:\\Code\\repo" })?.name).toBe("older");
  });

  it("ignores a launch long before the session", () => {
    const staleLaunch = [{ cwd: "/repo", model: LUNA, launchedAtMs: sessionStartMs - 60 * 60_000 }];

    expect(launchOfCodexSession(staleLaunch, { sessionId: CODEX_ID, cwd: "/repo" })).toBeUndefined();
  });

  it("never ties a launch to an exec run or to a session on another model", () => {
    const launch = [{ cwd: "/repo", model: LUNA, launchedAtMs: sessionStartMs - 5_000 }];

    expect(launchOfCodexSession(launch, { sessionId: CODEX_ID, cwd: "/repo", model: LUNA, isExecRun: true })).toBeUndefined();
    expect(launchOfCodexSession(launch, { sessionId: CODEX_ID, cwd: "/repo", model: ASTRA })).toBeUndefined();
    expect(launchOfCodexSession(launch, { sessionId: CODEX_ID, cwd: "/repo", model: LUNA })).toBe(launch[0]);
  });
});

describe("pairCodexLaunches", () => {
  const firstSessionId = "01a286cb-7454-7061-a506-da49d62d2de1";
  const secondSessionId = "01a286cb-9000-7061-a506-da49d62d2de1";
  const firstStartMs = codexSessionStartMs(firstSessionId)!;

  it("keeps a busy exec run in the same folder from taking the launch", () => {
    const launch = { name: "launch", cwd: "/repo", model: LUNA, launchedAtMs: firstStartMs - 5_000 };
    const execRun = { sessionId: firstSessionId, cwd: "/repo", model: LUNA, isExecRun: true };
    const interactive = { sessionId: secondSessionId, cwd: "/repo", model: undefined, isExecRun: false };

    const pairs = pairCodexLaunches([launch], [execRun, interactive]);

    expect(pairs.map((pair) => [pair.launch.name, pair.codexSession.sessionId])).toEqual([["launch", secondSessionId]]);
  });

  it("gives two launches in one folder each their own session in start order", () => {
    const launches = [
      { name: "second", cwd: "/repo", model: LUNA, launchedAtMs: firstStartMs - 2_000 },
      { name: "first", cwd: "/repo", model: LUNA, launchedAtMs: firstStartMs - 9_000 },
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

describe("withoutCodexSessions", () => {
  it("keeps Claude-only actions off Codex sessions", () => {
    const liveSessions = new Map([
      [CODEX_ID, liveSession(CODEX_ID, "codex")],
      ["claude-1", liveSession("claude-1", "interactive")],
    ]);
    const targets = [{ sessionId: CODEX_ID }, { sessionId: "claude-1" }, { sessionId: "suspended-claude" }];

    expect(withoutCodexSessions(targets, (sessionId) => liveSessions.get(sessionId)?.kind === "codex")).toEqual([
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
