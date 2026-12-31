import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyRolloutLines,
  CODEX_RECENT_MS,
  CodexLivenessEvidence,
  codexLiveSession,
  codexStatus,
  emptyRolloutSummary,
  CODEX_STALLED_TURN_MS,
  isSameDaemonProcess,
  parseDaemonPidFile,
  rolloutDayDirs,
} from "../../src/codexRollout";
import { cliRowTitles, sessionRowText, withCliRows } from "../../src/cliSessions";
import { CodexSessionScanner } from "../../src/codexSessions";

const SESSION_ID = "01a286cb-7454-7061-a506-da49d62d2de1";
const TURN_START_MS = Date.parse("2026-12-18T01:36:50.000Z");

function rolloutLine(secondsAfterStart: number, type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: new Date(TURN_START_MS + secondsAfterStart * 1000).toISOString(), type, payload });
}

function rollout(originator: string, { isFinished }: { isFinished: boolean }): string {
  const lines = [
    rolloutLine(0, "session_meta", { id: SESSION_ID, cwd: "D:\\Code\\repo", originator, source: "vscode" }),
    rolloutLine(1, "event_msg", { type: "task_started" }),
    rolloutLine(2, "turn_context", { model: "gpt-6-luna" }),
    rolloutLine(3, "event_msg", { type: "token_count" }),
  ];
  if (isFinished) {
    lines.push(rolloutLine(4, "event_msg", { type: "task_complete", last_agent_message: "done" }));
  }
  return lines.join("\n") + "\n";
}

function evidence(overrides: Partial<CodexLivenessEvidence>): CodexLivenessEvidence {
  return { isDaemonAlive: true, daemonStartedAtMs: TURN_START_MS - 60_000, lastGrowthMs: undefined, nowMs: TURN_START_MS + 10_000, ...overrides };
}

describe("applyRolloutLines", () => {
  it("reads id, cwd, originator, the last model, and an open turn", () => {
    const text = rollout("codex-tui", { isFinished: false }) + rolloutLine(5, "turn_context", { model: "gpt-6.3-astra" }) + "\n";

    const summary = applyRolloutLines(emptyRolloutSummary(), text);

    expect(summary).toMatchObject({ sessionId: SESSION_ID, cwd: "D:\\Code\\repo", originator: "codex-tui", model: "gpt-6.3-astra", isTurnOpen: true });
    expect(summary.lastEventMs).toBe(TURN_START_MS + 5000);
  });

  it("closes the turn on task_complete", () => {
    expect(applyRolloutLines(emptyRolloutSummary(), rollout("codex-tui", { isFinished: true })).isTurnOpen).toBe(false);
  });

  it("skips malformed and partial lines without throwing", () => {
    const text = ["not json", "{\"type\":", "null", "42", rollout("codex-tui", { isFinished: false })].join("\n");

    const summary = applyRolloutLines(emptyRolloutSummary(), text);

    expect(summary).toMatchObject({ sessionId: SESSION_ID, isTurnOpen: true, model: "gpt-6-luna" });
  });

  it("continues from an earlier summary", () => {
    const [firstHalf, secondHalf] = [rollout("codex-tui", { isFinished: false }), rolloutLine(9, "event_msg", { type: "task_complete" })];

    const summary = applyRolloutLines(applyRolloutLines(emptyRolloutSummary(), firstHalf), secondHalf);

    expect(summary).toMatchObject({ sessionId: SESSION_ID, model: "gpt-6-luna", isTurnOpen: false });
  });

  it("closes the turn on an abort or interrupt event", () => {
    for (const endType of ["turn_aborted", "turn_interrupted"]) {
      const text = rollout("codex-tui", { isFinished: false }) + rolloutLine(5, "event_msg", { type: endType }) + "\n";

      expect(applyRolloutLines(emptyRolloutSummary(), text).isTurnOpen).toBe(false);
    }
  });
});

describe("codexStatus", () => {
  const openTui = applyRolloutLines(emptyRolloutSummary(), rollout("codex-tui", { isFinished: false }));
  const finishedTui = applyRolloutLines(emptyRolloutSummary(), rollout("codex-tui", { isFinished: true }));
  const openExec = applyRolloutLines(emptyRolloutSummary(), rollout("codex_exec", { isFinished: false }));

  it("is busy for an open interactive turn with a live daemon", () => {
    expect(codexStatus(openTui, evidence({}))).toBe("busy");
  });

  it("is idle once the turn finishes", () => {
    expect(codexStatus(finishedTui, evidence({}))).toBe("idle");
  });

  it("is idle for a turn left open by a killed daemon", () => {
    expect(codexStatus(openTui, evidence({ isDaemonAlive: false }))).toBe("idle");
  });

  it("is idle for a turn left open before the daemon restarted", () => {
    expect(codexStatus(openTui, evidence({ daemonStartedAtMs: TURN_START_MS + 60_000 }))).toBe("idle");
  });

  it("is busy for an exec run only while its rollout keeps growing", () => {
    const nowMs = TURN_START_MS + 10 * 60_000;
    expect(codexStatus(openExec, evidence({ nowMs, lastGrowthMs: nowMs - 5_000 }))).toBe("busy");
    expect(codexStatus(openExec, evidence({ nowMs, lastGrowthMs: nowMs - CODEX_STALLED_TURN_MS - 1 }))).toBe("idle");
    expect(codexStatus(openExec, evidence({ nowMs, lastGrowthMs: undefined }))).toBe("idle");
  });

  it("keeps an exec run busy through a long silent tool call", () => {
    const nowMs = TURN_START_MS + 20 * 60_000;
    expect(codexStatus(openExec, evidence({ nowMs, lastGrowthMs: nowMs - 8 * 60_000 }))).toBe("busy");
  });

  it("is idle for an open interactive turn with no growth past the stalled window", () => {
    const nowMs = TURN_START_MS + 30 * 60_000;
    expect(codexStatus(openTui, evidence({ nowMs, lastGrowthMs: nowMs - 60_000 }))).toBe("busy");
    expect(codexStatus(openTui, evidence({ nowMs, lastGrowthMs: nowMs - CODEX_STALLED_TURN_MS - 1 }))).toBe("idle");
  });
});

describe("codexLiveSession", () => {
  const finishedTui = applyRolloutLines(emptyRolloutSummary(), rollout("codex-tui", { isFinished: true }));
  const finishedExec = applyRolloutLines(emptyRolloutSummary(), rollout("codex_exec", { isFinished: true }));

  it("keeps a recently used interactive session as an idle codex row with its model", () => {
    expect(codexLiveSession(finishedTui, evidence({}))).toMatchObject({
      sessionId: SESSION_ID,
      kind: "codex",
      status: "idle",
      model: "gpt-6-luna",
      cwd: "D:\\Code\\repo",
      processCount: 1,
    });
  });

  it("drops an interactive session unused past the recent window", () => {
    expect(codexLiveSession(finishedTui, evidence({ nowMs: TURN_START_MS + CODEX_RECENT_MS + 10_000 }))).toBeUndefined();
  });

  it("drops a finished exec run", () => {
    expect(codexLiveSession(finishedExec, evidence({}))).toBeUndefined();
  });

  it("drops a rollout with no session_meta", () => {
    expect(codexLiveSession(emptyRolloutSummary(), evidence({}))).toBeUndefined();
  });

  it("carries a thread spawn parent into the live row", () => {
    const meta = rolloutLine(0, "session_meta", {
      id: SESSION_ID,
      source: { subagent: { thread_spawn: { parent_thread_id: "parent" } } },
    });
    const started = rolloutLine(1, "event_msg", { type: "task_started" });
    const summary = applyRolloutLines(emptyRolloutSummary(), [meta, started].join("\n"));
    expect(codexLiveSession(summary, evidence({}))?.parentSessionId).toBe("parent");
  });

  it("shows a subagent's rollout only while it runs a turn", () => {
    const subagentMeta = rolloutLine(0, "session_meta", {
      id: SESSION_ID,
      cwd: "D:\\Code\\repo",
      originator: "codex-tui",
      parent_thread_id: "01a28989-2160-7462-98b3-5308d6daa9d9",
    });
    const [, ...turnLines] = rollout("codex-tui", { isFinished: false }).trimEnd().split("\n");
    const runningSubagent = applyRolloutLines(emptyRolloutSummary(), [subagentMeta, ...turnLines].join("\n") + "\n");
    const finishedSubagent = applyRolloutLines(runningSubagent, rolloutLine(9, "event_msg", { type: "task_complete" }) + "\n");

    expect(runningSubagent.parentThreadId).toBe("01a28989-2160-7462-98b3-5308d6daa9d9");
    expect(codexLiveSession(runningSubagent, evidence({}))?.status).toBe("busy");
    expect(codexLiveSession(finishedSubagent, evidence({}))).toBeUndefined();
  });
});

describe("codex rows", () => {
  const codexSession = codexLiveSession(
    applyRolloutLines(emptyRolloutSummary(), rollout("codex-tui", { isFinished: true })),
    evidence({}),
  )!;

  it("adds unpinned codex sessions after the pinned ones, once", () => {
    expect(withCliRows(["claude-1"], [codexSession])).toEqual(["claude-1", SESSION_ID]);
    expect(withCliRows([SESSION_ID, "claude-1"], [codexSession])).toEqual([SESSION_ID, "claude-1"]);
    expect(withCliRows(["claude-1"], [codexSession], [SESSION_ID])).toEqual(["claude-1"]);
  });

  it("titles an Antigravity row with its folder and model", () => {
    const agySession = { ...codexSession, kind: "antigravity", cwd: "/home/me/repo", model: "gemini-4-hydrogen-high" };
    expect(cliRowTitles([agySession])).toEqual({ [SESSION_ID]: "repo · gemini-4-hydrogen-high" });
  });

  it("titles a codex row with its folder and model", () => {
    expect(cliRowTitles([{ ...codexSession, cwd: "/home/me/repo" }])).toEqual({ [SESSION_ID]: "repo · gpt-6-luna" });
  });

  it("titles a codex row with its AI name when folder and model are unknown", () => {
    expect(cliRowTitles([{ ...codexSession, cwd: undefined, model: undefined }])).toEqual({ [SESSION_ID]: "GPT" });
  });

  it("puts the AI before all row details and includes a known model in the hover", () => {
    expect(sessionRowText(codexSession, ["READY", "watching", "2 copies running", ""])).toEqual({
      description: "GPT · READY · watching · 2 copies running",
      aiTooltip: "AI: GPT · gpt-6-luna",
    });
    expect(sessionRowText({ ...codexSession, kind: "antigravity", model: undefined }, [])).toEqual({
      description: "Antigravity",
      aiTooltip: "AI: Antigravity",
    });
  });

  it("names Claude on interactive and suspended rows without a model", () => {
    const interactive = { ...codexSession, kind: "interactive", model: undefined };
    for (const session of [interactive, undefined]) {
      expect(sessionRowText(session, ["", "ABC-123"])).toEqual({ description: "Claude · ABC-123", aiTooltip: "AI: Claude" });
    }
  });
});

describe("parseDaemonPidFile", () => {
  it("reads the pid and the Windows FILETIME start", () => {
    const daemon = parseDaemonPidFile(JSON.stringify({ pid: 25360, processStartTime: "134420320696496678" }), "win32");

    expect(daemon?.pid).toBe(25360);
    expect(new Date(daemon!.startedAtMs!).toISOString()).toBe("2026-12-18T01:47:49.649Z");
  });

  it("reads the start time as a FILETIME only on Windows", () => {
    expect(parseDaemonPidFile(JSON.stringify({ pid: 25360, processStartTime: "134420320696496678" }), "linux")).toEqual({
      pid: 25360,
      startedAtMs: undefined,
    });
  });

  it("matches the daemon to its process only by creation time", () => {
    expect(isSameDaemonProcess(1_000_000, 1_000_900)).toBe(true);
    expect(isSameDaemonProcess(1_000_000, 1_000_000 + 60_000)).toBe(false);
    expect(isSameDaemonProcess(1_000_000, undefined)).toBe(false);
  });

  it("tolerates junk", () => {
    expect(parseDaemonPidFile("")).toBeUndefined();
    expect(parseDaemonPidFile("{\"pid\":\"x\"}")).toBeUndefined();
    expect(parseDaemonPidFile("{\"pid\":7}")).toEqual({ pid: 7, startedAtMs: undefined });
  });
});

describe("rolloutDayDirs", () => {
  it("lists local date folders newest first", () => {
    expect(rolloutDayDirs(new Date(2026, 0, 1, 12).getTime(), 2)).toEqual(["2026/01/01", "2025/12/31"]);
  });
});

describe("CodexSessionScanner", () => {
  const tempDirs: string[] = [];
  afterEach(() => tempDirs.splice(0).forEach((tempDir) => fs.rmSync(tempDir, { recursive: true, force: true })));

  function codexHomeWithRollout(rolloutText: string, nowMs: number): { codexHome: string; rolloutPath: string } {
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "codex-home-"));
    tempDirs.push(codexHome);
    const dayDir = path.join(codexHome, "sessions", ...rolloutDayDirs(nowMs, 1)[0].split("/"));
    fs.mkdirSync(dayDir, { recursive: true });
    const rolloutPath = path.join(dayDir, `rollout-2026-12-17T19-36-50-${SESSION_ID}.jsonl`);
    fs.writeFileSync(rolloutPath, rolloutText);
    return { codexHome, rolloutPath };
  }

  it("counts an exec run busy while it grows and idle once it goes quiet", async () => {
    const nowMs = TURN_START_MS + 60_000;
    const { codexHome, rolloutPath } = codexHomeWithRollout(rollout("codex_exec", { isFinished: false }), nowMs);
    const scanner = new CodexSessionScanner(codexHome);

    expect((await scanner.scan(nowMs)).map((session) => session.status)).toEqual(["busy"]);
    fs.appendFileSync(rolloutPath, rolloutLine(70, "event_msg", { type: "token_count" }) + "\n");
    expect((await scanner.scan(nowMs + CODEX_STALLED_TURN_MS)).map((session) => session.status)).toEqual(["busy"]);
    expect(await scanner.scan(nowMs + 3 * CODEX_STALLED_TURN_MS)).toEqual([]);
  });

  it("reads a half-written last line only once it ends", async () => {
    const nowMs = TURN_START_MS + 60_000;
    const { codexHome, rolloutPath } = codexHomeWithRollout(rollout("codex-tui", { isFinished: false }), nowMs);
    const scanner = new CodexSessionScanner(codexHome);
    await scanner.scan(nowMs);

    const modelSwitch = rolloutLine(80, "turn_context", { model: "gpt-6.3-astra" });
    fs.appendFileSync(rolloutPath, modelSwitch.slice(0, 20));
    expect((await scanner.scan(nowMs)).map((session) => session.model)).toEqual(["gpt-6-luna"]);
    fs.appendFileSync(rolloutPath, modelSwitch.slice(20) + "\n");
    expect((await scanner.scan(nowMs)).map((session) => session.model)).toEqual(["gpt-6.3-astra"]);
  });

  it("reads only the head and tail of a large rollout on first sight", async () => {
    const nowMs = TURN_START_MS + 60_000;
    const [metaLine, ...turnLines] = rollout("codex-tui", { isFinished: false }).trimEnd().split("\n");
    const fillerLine = rolloutLine(1, "response_item", { type: "message", text: "x".repeat(200) });
    const fillerLines = Array.from({ length: 8_000 }, () => fillerLine);
    const rolloutText = [metaLine, ...fillerLines, ...turnLines, rolloutLine(5, "turn_context", { model: "gpt-6.3-astra" })].join("\n") + "\n";
    expect(rolloutText.length).toBeGreaterThan(1024 * 1024);
    const { codexHome } = codexHomeWithRollout(rolloutText, nowMs);

    const [codexSession] = await new CodexSessionScanner(codexHome).scan(nowMs);

    expect(codexSession).toMatchObject({ sessionId: SESSION_ID, cwd: "D:\\Code\\repo", model: "gpt-6.3-astra" });
  });

  it("keeps a turn start and model written only in the skipped middle of a large rollout", async () => {
    const nowMs = TURN_START_MS + 60_000;
    const [metaLine, turnStartLine, modelLine] = rollout("codex_exec", { isFinished: false }).trimEnd().split("\n");
    const fillerLine = rolloutLine(1, "response_item", { type: "message", text: "x".repeat(200) });
    const fillerLines = Array.from({ length: 8_000 }, () => fillerLine);
    const tokenLines = Array.from({ length: 4_000 }, () => rolloutLine(3, "event_msg", { type: "token_count", text: "y".repeat(200) }));
    const rolloutText = [metaLine, ...fillerLines, turnStartLine, modelLine, ...fillerLines, ...tokenLines].join("\n") + "\n";
    expect(rolloutText.length - rolloutText.lastIndexOf(modelLine)).toBeGreaterThan(512 * 1024);
    const { codexHome } = codexHomeWithRollout(rolloutText, nowMs);

    const sessions = await new CodexSessionScanner(codexHome).scan(nowMs);

    expect(sessions).toMatchObject([{ sessionId: SESSION_ID, status: "busy", model: "gpt-6-luna" }]);
  });

  it("finds session_meta in a large rollout whose first line is longer than one read", async () => {
    const nowMs = TURN_START_MS + 60_000;
    const longMetaLine = rolloutLine(0, "session_meta", {
      id: SESSION_ID,
      cwd: "D:\\Code\\repo",
      originator: "codex-tui",
      base_instructions: "z".repeat(600 * 1024),
    });
    const [, ...turnLines] = rollout("codex-tui", { isFinished: true }).trimEnd().split("\n");
    const fillerLine = rolloutLine(1, "response_item", { type: "message", text: "x".repeat(200) });
    const rolloutText = [longMetaLine, ...Array.from({ length: 4_000 }, () => fillerLine), ...turnLines].join("\n") + "\n";
    const { codexHome } = codexHomeWithRollout(rolloutText, nowMs);

    const sessions = await new CodexSessionScanner(codexHome).scan(nowMs);

    expect(sessions).toMatchObject([{ sessionId: SESSION_ID, cwd: "D:\\Code\\repo" }]);
  });

  it("falls back to the daemon pid when its start time can't be read, and retries only after a cooldown", async () => {
    const nowMs = TURN_START_MS + 60_000;
    const daemonStartedAtMs = TURN_START_MS - 60_000;
    const { codexHome } = codexHomeWithRollout(rollout("codex-tui", { isFinished: false }), nowMs);
    const daemonDir = path.join(codexHome, "app-server-daemon");
    fs.mkdirSync(daemonDir);
    const processStartTime = String((BigInt(daemonStartedAtMs) + BigInt(11_644_473_600_000)) * BigInt(10_000));
    fs.writeFileSync(path.join(daemonDir, "daemon.pid"), JSON.stringify({ pid: process.pid, processStartTime }));
    let creationQueryCount = 0;
    const scanner = new CodexSessionScanner(codexHome, "win32", async () => {
      creationQueryCount++;
      return undefined;
    });

    expect((await scanner.scan(nowMs)).map((session) => session.status)).toEqual(["busy"]);
    await scanner.scan(nowMs + 1_000);
    expect(creationQueryCount).toBe(1);
    await scanner.scan(nowMs + 31_000);
    expect(creationQueryCount).toBe(2);
  });

  it("counts a daemon pid busy only when its process was created when the pid file says", async () => {
    const nowMs = TURN_START_MS + 60_000;
    const daemonStartedAtMs = TURN_START_MS - 60_000;
    const { codexHome } = codexHomeWithRollout(rollout("codex-tui", { isFinished: false }), nowMs);
    const daemonDir = path.join(codexHome, "app-server-daemon");
    fs.mkdirSync(daemonDir);
    const processStartTime = String((BigInt(daemonStartedAtMs) + BigInt(11_644_473_600_000)) * BigInt(10_000));
    fs.writeFileSync(path.join(daemonDir, "daemon.pid"), JSON.stringify({ pid: process.pid, processStartTime }));

    const reusedPidScanner = new CodexSessionScanner(codexHome, "win32", async () => daemonStartedAtMs + 3_600_000);
    const daemonScanner = new CodexSessionScanner(codexHome, "win32", async () => daemonStartedAtMs + 500);

    expect((await reusedPidScanner.scan(nowMs)).map((session) => session.status)).toEqual(["idle"]);
    expect((await daemonScanner.scan(nowMs)).map((session) => session.status)).toEqual(["busy"]);
  });
});
