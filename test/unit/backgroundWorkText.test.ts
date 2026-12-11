import { describe, expect, it } from "vitest";
import { BackgroundTask } from "../../src/backgroundWork";
import { backgroundWorkDescription, backgroundWorkTooltipLines, isRunningInBackground } from "../../src/backgroundWorkText";

const NOW_MS = Date.parse("2026-12-11T12:00:00Z");
const MINUTE_MS = 60_000;

function task(overrides: Partial<BackgroundTask>): BackgroundTask {
  return {
    toolUseId: "toolu_1",
    kind: "subagent",
    description: "Explore the tree",
    startedAtMs: NOW_MS - 3 * MINUTE_MS,
    ...overrides,
  };
}

function wakeup(minutesAway: number, description = ""): BackgroundTask {
  return task({
    toolUseId: `wake_${minutesAway}`,
    kind: "wakeup",
    description,
    startedAtMs: NOW_MS - MINUTE_MS,
    endsAtMs: NOW_MS + minutesAway * MINUTE_MS,
  });
}

describe("backgroundWorkDescription", () => {
  it("is empty when nothing runs in the background", () => {
    expect(backgroundWorkDescription([], false, NOW_MS)).toBe("");
  });

  it("orders agents, watching, then the next wakeup", () => {
    const tasks = [
      wakeup(9),
      task({ toolUseId: "a1" }),
      task({ toolUseId: "m1", kind: "monitor" }),
      task({ toolUseId: "a2" }),
      wakeup(4),
    ];

    expect(backgroundWorkDescription(tasks, false, NOW_MS)).toBe("2 agents · watching · wakes in 4m");
  });

  it("says 1 agent in the singular", () => {
    expect(backgroundWorkDescription([task({})], false, NOW_MS)).toBe("1 agent");
  });

  it.each([
    ["a background shell task", [task({ kind: "shell" })], false],
    ["a monitor", [task({ kind: "monitor" })], false],
    ["only the session file's shell status", [], true],
  ])("says watching for %s", (_case, tasks, hasBackgroundShell) => {
    expect(backgroundWorkDescription(tasks, hasBackgroundShell, NOW_MS)).toBe("watching");
  });

  it.each([
    [0.5, "wakes in <1m"],
    [4, "wakes in 4m"],
    [60, "wakes in 1h"],
    [65, "wakes in 1h 5m"],
  ])("writes a wakeup %d minutes away as %s", (minutesAway, expected) => {
    expect(backgroundWorkDescription([wakeup(minutesAway)], false, NOW_MS)).toBe(expected);
  });
});

describe("backgroundWorkTooltipLines", () => {
  it("gives each task its icon, name, and age", () => {
    const tasks = [
      task({ toolUseId: "a1", description: "Review the diff" }),
      task({ toolUseId: "m1", kind: "monitor", description: "Watch CI", startedAtMs: NOW_MS - 65 * MINUTE_MS }),
      task({ toolUseId: "s1", kind: "shell", description: "npm test", startedAtMs: NOW_MS - 10_000 }),
      wakeup(4, "Check the deploy"),
    ];

    expect(backgroundWorkTooltipLines(tasks, false, NOW_MS)).toEqual([
      "$(hubot) Review the diff · 3m",
      "$(eye) Watch CI · 1h 5m",
      "$(terminal) npm test · <1m",
      "$(clock) Check the deploy · wakes in 4m",
    ]);
  });

  it("names an unnamed task by its kind", () => {
    expect(backgroundWorkTooltipLines([wakeup(4)], false, NOW_MS)).toEqual(["$(clock) Wakeup · wakes in 4m"]);
  });

  it("escapes markdown and icon syntax in descriptions", () => {
    const [line] = backgroundWorkTooltipLines([task({ description: "Fix *all* $(bug) [links]" })], false, NOW_MS);

    expect(line).toBe("$(hubot) Fix \\*all\\* \\$\\(bug\\) \\[links\\] · 3m");
  });

  it("adds a background shell line only when no watch task explains it", () => {
    expect(backgroundWorkTooltipLines([], true, NOW_MS)).toEqual(["$(eye) Waiting on a background shell"]);
    expect(backgroundWorkTooltipLines([task({})], true, NOW_MS)).toEqual([
      "$(hubot) Explore the tree · 3m",
      "$(eye) Waiting on a background shell",
    ]);
    expect(backgroundWorkTooltipLines([task({ kind: "shell", description: "npm test" })], true, NOW_MS)).toEqual([
      "$(terminal) npm test · 3m",
    ]);
  });
});

describe("isRunningInBackground", () => {
  it("is true for an agent, a monitor, a shell task, or a waiting shell", () => {
    expect(isRunningInBackground([task({})], false)).toBe(true);
    expect(isRunningInBackground([task({ kind: "monitor" })], false)).toBe(true);
    expect(isRunningInBackground([task({ kind: "shell" })], false)).toBe(true);
    expect(isRunningInBackground([], true)).toBe(true);
  });

  it("is false with nothing or only a pending wakeup", () => {
    expect(isRunningInBackground([], false)).toBe(false);
    expect(isRunningInBackground([wakeup(4)], false)).toBe(false);
  });
});
