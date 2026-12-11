import { describe, expect, it } from "vitest";
import {
  BackgroundWorkState,
  createBackgroundWorkState,
  foldBackgroundWork,
  inFlightTasks,
  STALE_TASK_MS,
} from "../../src/backgroundWork";

const START_ISO = "2026-12-10T10:00:00.000Z";
const START_MS = Date.parse(START_ISO);
const MINUTE_MS = 60_000;

function isoAt(offsetMs: number): string {
  return new Date(START_MS + offsetMs).toISOString();
}

function toolUse(id: string, name: string, input: unknown, offsetMs = 0): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: isoAt(offsetMs),
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
}

function toolResult(toolUseId: string, content: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "user",
    timestamp: isoAt(1000),
    message: { content: [{ type: "tool_result", tool_use_id: toolUseId, content, ...extra }] },
  });
}

function notificationText(toolUseId: string, status: string, taskId = "b5uwkx18v"): string {
  return [
    "<task-notification>",
    `<task-id>${taskId}</task-id>`,
    `<tool-use-id>${toolUseId}</tool-use-id>`,
    `<status>${status}</status>`,
    "<summary>Background command finished</summary>",
    "</task-notification>",
  ].join("\n");
}

function queuedNotification(toolUseId: string, status: string): string {
  return JSON.stringify({
    type: "queue-operation",
    operation: "enqueue",
    timestamp: isoAt(5 * MINUTE_MS),
    content: notificationText(toolUseId, status),
  });
}

function userPrompt(content: unknown, offsetMs = 10 * MINUTE_MS): string {
  return JSON.stringify({ type: "user", timestamp: isoAt(offsetMs), message: { role: "user", content } });
}

function foldAll(lines: unknown[]): BackgroundWorkState {
  return foldBackgroundWork(createBackgroundWorkState(), lines);
}

function openIds(state: BackgroundWorkState, nowMs = START_MS + MINUTE_MS): string[] {
  return inFlightTasks(state, nowMs).map((task) => task.toolUseId);
}

const ASYNC_AGENT_ACK = [
  { type: "text", text: "Async agent launched successfully. agentId: aea5ebe42eda1920f (internal ID - do not mention to user." },
];
const BASH_ACK = "Command running in background with ID: b2m192yeq. Output is being written to: /tmp/x.output";
const MONITOR_ACK = "Monitor started (task bpcb4ksao, expires in 30m unless the source ends first)";

describe("foldBackgroundWork", () => {
  it("keeps an async subagent open until its task notification completes it", () => {
    const launched = foldAll([
      toolUse("toolu_agent", "Agent", { description: "Review the diff", prompt: "x", run_in_background: true }),
      toolResult("toolu_agent", ASYNC_AGENT_ACK),
    ]);
    expect(inFlightTasks(launched, START_MS + MINUTE_MS)).toEqual([
      { toolUseId: "toolu_agent", kind: "subagent", description: "Review the diff", startedAtMs: START_MS, taskId: "aea5ebe42eda1920f" },
    ]);

    const finished = foldBackgroundWork(launched, [queuedNotification("toolu_agent", "completed")]);
    expect(openIds(finished)).toEqual([]);
  });

  it("closes a foreground subagent when its result arrives", () => {
    const running = foldAll([toolUse("toolu_fg", "Agent", { description: "Find callers" })]);
    expect(openIds(running)).toEqual(["toolu_fg"]);

    const finished = foldBackgroundWork(running, [toolResult("toolu_fg", [{ type: "text", text: "Found 3 callers." }])]);
    expect(openIds(finished)).toEqual([]);
  });

  it("treats the legacy Task tool as a subagent", () => {
    const state = foldAll([toolUse("toolu_task", "Task", { description: "Old style" })]);
    expect(inFlightTasks(state, START_MS)[0]?.kind).toBe("subagent");
  });

  it("opens a background shell and keeps it open past its launch ack", () => {
    const state = foldAll([
      toolUse("toolu_bash", "Bash", { command: "npm test", description: "Run tests", run_in_background: true }),
      toolResult("toolu_bash", BASH_ACK),
    ]);
    expect(inFlightTasks(state, START_MS)).toEqual([
      { toolUseId: "toolu_bash", kind: "shell", description: "Run tests", startedAtMs: START_MS, taskId: "b2m192yeq" },
    ]);
    expect(openIds(foldBackgroundWork(state, [queuedNotification("toolu_bash", "failed")]))).toEqual([]);
  });

  it("ignores a foreground Bash call", () => {
    expect(openIds(foldAll([toolUse("toolu_fg_bash", "Bash", { command: "ls" })]))).toEqual([]);
  });

  it("opens a monitor and closes it from a task notification in a user turn", () => {
    const state = foldAll([
      toolUse("toolu_mon", "Monitor", { description: "Wait for deploy", command: "until done; do sleep 5; done" }),
      toolResult("toolu_mon", MONITOR_ACK),
    ]);
    expect(inFlightTasks(state, START_MS)[0]).toMatchObject({ kind: "monitor", description: "Wait for deploy", taskId: "bpcb4ksao" });

    const asStringTurn = foldBackgroundWork(state, [userPrompt(notificationText("toolu_mon", "killed"))]);
    expect(openIds(asStringTurn)).toEqual([]);
    const asTextBlockTurn = foldBackgroundWork(state, [userPrompt([{ type: "text", text: notificationText("toolu_mon", "stopped") }])]);
    expect(openIds(asTextBlockTurn)).toEqual([]);
  });

  it("keeps a monitor open through its events and closes it on the expiry event, which has no status or tool use id", () => {
    const monitorNotice = (event: string) =>
      JSON.stringify({
        type: "queue-operation",
        operation: "enqueue",
        timestamp: isoAt(5 * MINUTE_MS),
        content: `<task-notification>\n<task-id>bpcb4ksao</task-id>\n<summary>Monitor event: "Watch"</summary>\n<event>${event}</event>\n</task-notification>`,
      });
    const state = foldAll([toolUse("toolu_mon", "Monitor", { description: "Watch" }), toolResult("toolu_mon", MONITOR_ACK), monitorNotice("deploy 50%")]);
    expect(openIds(state)).toEqual(["toolu_mon"]);

    const expired = foldBackgroundWork(state, [monitorNotice("[Monitor expired after 30m with 1 event delivered. Re-arm it if you still need the watch.]")]);
    expect(openIds(expired)).toEqual([]);
  });

  it("ends a monitor at the lifetime its launch ack names", () => {
    const state = foldAll([toolUse("toolu_mon", "Monitor", { description: "Watch" }), toolResult("toolu_mon", MONITOR_ACK)]);
    expect(inFlightTasks(state, START_MS + 29 * MINUTE_MS)).toHaveLength(1);
    expect(inFlightTasks(state, START_MS + 30 * MINUTE_MS)).toHaveLength(0);
  });

  it("closes a task whose result is an error", () => {
    const state = foldAll([
      toolUse("toolu_bad", "Bash", { command: "nope", run_in_background: true }),
      toolResult("toolu_bad", "spawn failed", { is_error: true }),
    ]);
    expect(openIds(state)).toEqual([]);
  });

  it("keeps a task open on a status that is not final", () => {
    const state = foldAll([
      toolUse("toolu_bash", "Bash", { command: "npm test", run_in_background: true }),
      queuedNotification("toolu_bash", "running"),
    ]);
    expect(openIds(state)).toEqual(["toolu_bash"]);
  });

  it("closes a task that TaskStop names by its task id or tool use id", () => {
    const launched = [
      toolUse("toolu_agent", "Agent", { description: "Slow review", run_in_background: true }),
      toolResult("toolu_agent", ASYNC_AGENT_ACK),
      toolUse("toolu_bash", "Bash", { command: "sleep 99", run_in_background: true }),
      toolResult("toolu_bash", BASH_ACK),
    ];
    const byTaskId = foldAll([...launched, toolUse("toolu_stop", "TaskStop", { task_id: "aea5ebe42eda1920f" })]);
    expect(openIds(byTaskId)).toEqual(["toolu_bash"]);
    const byToolUseId = foldAll([...launched, toolUse("toolu_stop", "TaskStop", { taskId: "toolu_bash" })]);
    expect(openIds(byToolUseId)).toEqual(["toolu_agent"]);
  });

  it("opens a wakeup that ends after its delay", () => {
    const state = foldAll([toolUse("toolu_wake", "ScheduleWakeup", { delaySeconds: 150, reason: "Wait for PR bots", prompt: "check" })]);
    const [wakeup] = inFlightTasks(state, START_MS);
    expect(wakeup).toMatchObject({ kind: "wakeup", description: "Wait for PR bots", endsAtMs: START_MS + 150_000 });
    expect(openIds(state, START_MS + 150_000)).toEqual([]);
  });

  it("replaces an older open wakeup with a newer one", () => {
    const state = foldAll([
      toolUse("toolu_wake_1", "ScheduleWakeup", { delaySeconds: 600 }),
      toolUse("toolu_wake_2", "ScheduleWakeup", { delaySeconds: 300 }, MINUTE_MS),
    ]);
    expect(openIds(state, START_MS + 2 * MINUTE_MS)).toEqual(["toolu_wake_2"]);
  });

  it("closes open wakeups on a stop wakeup without opening one", () => {
    const state = foldAll([
      toolUse("toolu_wake", "ScheduleWakeup", { delaySeconds: 600 }),
      toolUse("toolu_stop", "ScheduleWakeup", { stop: true, delaySeconds: 60 }, MINUTE_MS),
    ]);
    expect(openIds(state, START_MS + 2 * MINUTE_MS)).toEqual([]);
  });

  it("closes open wakeups on a user prompt but keeps other work", () => {
    const state = foldAll([
      toolUse("toolu_wake", "ScheduleWakeup", { delaySeconds: 3600 }),
      toolUse("toolu_bash", "Bash", { command: "npm test", run_in_background: true }),
      userPrompt("what's next?"),
    ]);
    expect(openIds(state)).toEqual(["toolu_bash"]);
  });

  it("does not treat injected or non-typed user records as prompts", () => {
    const state = foldAll([
      toolUse("toolu_wake", "ScheduleWakeup", { delaySeconds: 3600 }),
      userPrompt("<local-command-stdout>ok</local-command-stdout>"),
      JSON.stringify({ type: "user", isMeta: true, timestamp: isoAt(0), message: { content: "skill body" } }),
      toolResult("toolu_other", "done"),
    ]);
    expect(openIds(state)).toEqual(["toolu_wake"]);
  });

  it("skips malformed lines and unknown shapes", () => {
    const state = foldAll([
      "{not json",
      "",
      42,
      null,
      JSON.stringify({ type: "assistant", message: { content: "plain text" } }),
      JSON.stringify({ type: "assistant", timestamp: isoAt(0), message: { content: [{ type: "tool_use", name: "Agent" }] } }),
      JSON.stringify({ type: "queue-operation", operation: "enqueue", content: { nested: true } }),
      toolUse("toolu_agent", "Agent", { description: "Survives" }),
    ]);
    expect(openIds(state)).toEqual(["toolu_agent"]);
  });

  it("accepts already parsed records", () => {
    const state = foldAll([JSON.parse(toolUse("toolu_agent", "Agent", { description: "Parsed" }))]);
    expect(openIds(state)).toEqual(["toolu_agent"]);
  });

  it("does not change the state it was given", () => {
    const before = foldAll([toolUse("toolu_agent", "Agent", { description: "x" })]);
    const snapshot = JSON.stringify(before);
    foldBackgroundWork(before, [toolResult("toolu_agent", "done")]);
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("folds in chunks to the same state as all at once", () => {
    const lines = [
      toolUse("toolu_agent", "Agent", { description: "Review", run_in_background: true }),
      toolResult("toolu_agent", ASYNC_AGENT_ACK),
      toolUse("toolu_bash", "Bash", { command: "npm test", run_in_background: true }),
      toolResult("toolu_bash", BASH_ACK),
      toolUse("toolu_wake", "ScheduleWakeup", { delaySeconds: 600 }),
      queuedNotification("toolu_bash", "completed"),
      toolUse("toolu_mon", "Monitor", { description: "Watch" }),
      toolResult("toolu_mon", MONITOR_ACK),
      userPrompt("keep going"),
    ];
    const whole = foldAll(lines);
    for (let splitAt = 0; splitAt <= lines.length; splitAt++) {
      const chunked = foldBackgroundWork(foldAll(lines.slice(0, splitAt)), lines.slice(splitAt));
      expect(chunked).toEqual(whole);
    }
    expect(openIds(whole)).toEqual(["toolu_agent", "toolu_mon"]);
  });
});

describe("inFlightTasks", () => {
  it("drops a task older than the stale limit", () => {
    const state = foldAll([toolUse("toolu_agent", "Agent", { description: "Forgotten", run_in_background: true })]);
    expect(openIds(state, START_MS + STALE_TASK_MS)).toEqual(["toolu_agent"]);
    expect(openIds(state, START_MS + STALE_TASK_MS + 1)).toEqual([]);
  });

  it("lists tasks oldest first", () => {
    const state = foldAll([
      toolUse("toolu_late", "Agent", { description: "Late" }, 2 * MINUTE_MS),
      toolUse("toolu_early", "Agent", { description: "Early" }, MINUTE_MS),
    ]);
    expect(openIds(state, START_MS + 3 * MINUTE_MS)).toEqual(["toolu_early", "toolu_late"]);
  });
});
