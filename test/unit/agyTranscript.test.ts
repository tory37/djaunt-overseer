import { describe, expect, it } from "vitest";
import {
  AGY_SESSION_KIND,
  AGY_STALLED_TURN_MS,
  AgyLivenessEvidence,
  agyLiveSession,
  agyStatus,
  applyProcessLogLines,
  applyTranscriptLines,
  conversationFolders,
  emptyAgyProcessLog,
  emptyAgyTranscriptSummary,
} from "../../src/agyTranscript";

const CONVERSATION_ID = "468cbcaf-7c2d-4ad6-be2a-35ffc4334c4d";
const SUBAGENT_ID = "8328dd24-ae8a-4699-8f46-cbf8b77cc98d";

// Copied from a real agy 1.6.0 transcript, with long content cut down.
const USER_INPUT =
  '{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"2026-12-18T14:21:33Z","content":"<USER_REQUEST>\\nGenerate an icon\\n</USER_REQUEST>"}';
const PLANNER_WITH_TOOL =
  '{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-12-18T14:21:33Z","model":"gemini-4-hydrogen-low","input_tokens":18570,"cache_read_tokens":0,"output_tokens":436,"content":"I\'ll generate it.","thinking":"...","tool_calls":[{"name":"invoke_subagent","args":{"Prompt":"\\"Generate a lantern icon\\""}}]}';
const TOOL_RESULT =
  '{"step_index":2,"source":"MODEL","type":"GENERIC","status":"DONE","created_at":"2026-12-18T14:21:35Z","content":"Created the following subagent: ..."}';
const PLANNER_REPLY =
  '{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-12-18T14:21:38Z","model":"gemini-4-hydrogen-low","input_tokens":2332,"cache_read_tokens":17178,"output_tokens":29,"content":"Waiting for `image-generator` to finish."}';
const SYSTEM_MESSAGE =
  '{"step_index":4,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","created_at":"2026-12-18T14:21:48Z","content":"<SYSTEM_MESSAGE>[Message] sender=8328dd24 content=Failed</SYSTEM_MESSAGE>"}';

const START_MS = Date.parse("2026-12-18T14:21:33Z");
const LAST_MS = Date.parse("2026-12-18T14:21:48Z");

function summaryOf(...lines: string[]) {
  return applyTranscriptLines(emptyAgyTranscriptSummary(CONVERSATION_ID), lines.join("\n") + "\n");
}

function evidence(overrides: Partial<AgyLivenessEvidence>): AgyLivenessEvidence {
  return { isPresenceHeld: true, lastGrowthMs: LAST_MS, nowMs: LAST_MS + 1_000, ...overrides };
}

const FOLDER = { cwd: "D:\\Code\\repo", isPrintMode: false };

describe("applyTranscriptLines", () => {
  it("opens a turn on user input and keeps it open through tool calls and results", () => {
    expect(summaryOf(USER_INPUT).isTurnOpen).toBe(true);
    expect(summaryOf(USER_INPUT, PLANNER_WITH_TOOL).isTurnOpen).toBe(true);
    expect(summaryOf(USER_INPUT, PLANNER_WITH_TOOL, TOOL_RESULT).isTurnOpen).toBe(true);
  });

  it("closes a turn at a model reply that calls no tool", () => {
    const summary = summaryOf(USER_INPUT, PLANNER_WITH_TOOL, TOOL_RESULT, PLANNER_REPLY);

    expect(summary).toMatchObject({ isTurnOpen: false, model: "gemini-4-hydrogen-low", startedAtMs: START_MS });
  });

  it("reopens a turn when a system message wakes the agent", () => {
    const summary = summaryOf(USER_INPUT, PLANNER_REPLY, SYSTEM_MESSAGE);

    expect(summary).toMatchObject({ isTurnOpen: true, lastEventMs: LAST_MS });
  });

  it("reads lines that arrive across scans like one read", () => {
    const firstScan = summaryOf(USER_INPUT, PLANNER_WITH_TOOL);
    const secondScan = applyTranscriptLines(firstScan, `${TOOL_RESULT}\n${PLANNER_REPLY}\n`);

    expect(secondScan).toEqual(summaryOf(USER_INPUT, PLANNER_WITH_TOOL, TOOL_RESULT, PLANNER_REPLY));
  });

  it("skips broken lines, unknown types, and unknown fields", () => {
    const unknownType = '{"type":"BRAND_NEW_STEP","created_at":"2026-12-18T14:21:40Z","extra":{"nested":true}}';
    const summary = summaryOf(USER_INPUT, "{not json", "null", "42", unknownType, PLANNER_REPLY);

    expect(summary.isTurnOpen).toBe(false);
    expect(summary.lastEventMs).toBe(Date.parse("2026-12-18T14:21:38Z"));
  });
});

describe("agyStatus", () => {
  const openTurn = summaryOf(USER_INPUT, PLANNER_WITH_TOOL);

  it("is busy while an open turn's transcript keeps growing", () => {
    expect(agyStatus(openTurn, evidence({}))).toBe("busy");
  });

  it("reads a long-silent open turn as idle, since it was interrupted", () => {
    expect(agyStatus(openTurn, evidence({ nowMs: LAST_MS + AGY_STALLED_TURN_MS }))).toBe("idle");
  });

  it("is idle once the turn closed", () => {
    expect(agyStatus(summaryOf(USER_INPUT, PLANNER_REPLY), evidence({}))).toBe("idle");
  });
});

describe("agyLiveSession", () => {
  it("is a row while the presence lock is held, busy or idle", () => {
    const idle = agyLiveSession(summaryOf(USER_INPUT, PLANNER_REPLY), FOLDER, evidence({}));

    expect(idle).toMatchObject({
      sessionId: CONVERSATION_ID,
      kind: AGY_SESSION_KIND,
      status: "idle",
      cwd: "D:\\Code\\repo",
      model: "gemini-4-hydrogen-low",
      startedAtMs: START_MS,
      isExecRun: false,
    });
    expect(agyLiveSession(summaryOf(USER_INPUT), FOLDER, evidence({}))?.status).toBe("busy");
  });

  it("is never a row once the lock is released, even mid-turn", () => {
    expect(agyLiveSession(summaryOf(USER_INPUT), FOLDER, evidence({ isPresenceHeld: false }))).toBeUndefined();
  });

  it("is a row only while busy where the lock can't be read", () => {
    expect(agyLiveSession(summaryOf(USER_INPUT), FOLDER, evidence({ isPresenceHeld: undefined }))?.status).toBe("busy");
    expect(agyLiveSession(summaryOf(USER_INPUT, PLANNER_REPLY), FOLDER, evidence({ isPresenceHeld: undefined }))).toBeUndefined();
  });
});

// Copied from a real agy 1.6.0 process log, with the scratch folder renamed.
const PROCESS_LOG = [
  "I1218 08:27:29.526786       1 server.go:374] Creating CLI server backend: product=antigravity workspaceDirs=[D:\\Code\\My Repo] appDataDir=C:\\Users\\me\\.gemini\\antigravity-cli languageServer=true",
  "I1218 08:27:29.528882       1 manager.go:799] Initializing CLI store manager for workspace D:\\Code\\My Repo\r",
  `I1218 08:27:30.831980       1 server.go:1555] Created conversation ${CONVERSATION_ID} (backend=BACKEND_TYPE_UNSPECIFIED)`,
  `I1218 08:27:30.832946       1 session.go:221] Print mode: conversation=${CONVERSATION_ID}, sending message`,
  "",
].join("\n");

describe("process logs", () => {
  it("reads the workspace folder and the conversations each process opened", () => {
    const processLog = applyProcessLogLines(emptyAgyProcessLog(), PROCESS_LOG);

    expect(processLog.cwd).toBe("D:\\Code\\My Repo");
    expect([...processLog.conversationIds]).toEqual([CONVERSATION_ID]);
    expect([...processLog.printModeConversationIds]).toEqual([CONVERSATION_ID]);
  });

  it("gives a conversation the folder of the newest process that opened it", () => {
    const olderLog = applyProcessLogLines(emptyAgyProcessLog(), PROCESS_LOG);
    const newerLog = applyProcessLogLines(
      emptyAgyProcessLog(),
      `I1218 09:00:00.0 1 manager.go:799] Initializing CLI store manager for workspace /home/me/other\nI1218 09:00:01.0 1 conversation_manager.go:1973] Streaming conversation ${CONVERSATION_ID}\nCreated conversation ${SUBAGENT_ID}\n`,
    );

    const folders = conversationFolders([olderLog, newerLog]);

    expect(folders.get(CONVERSATION_ID)).toEqual({ cwd: "/home/me/other", isPrintMode: false });
    expect(folders.get(SUBAGENT_ID)?.cwd).toBe("/home/me/other");
  });
});
