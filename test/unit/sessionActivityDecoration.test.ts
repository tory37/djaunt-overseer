import { describe, expect, it } from "vitest";
import { BackgroundTask, BackgroundWorkKind } from "../../src/backgroundWork";
import { SessionActivityInputs, sessionActivityDecoration } from "../../src/sessionActivityDecoration";

const NOW_MS = Date.parse("2026-12-11T12:00:00Z");
const MINUTE_MS = 60_000;

function task(kind: BackgroundWorkKind, index = 0): BackgroundTask {
  return {
    toolUseId: `${kind}_${index}`,
    kind,
    description: "",
    startedAtMs: NOW_MS - MINUTE_MS,
    endsAtMs: kind === "wakeup" ? NOW_MS + 4 * MINUTE_MS : undefined,
  };
}

function agents(count: number): BackgroundTask[] {
  return Array.from({ length: count }, (_, index) => task("subagent", index));
}

function inputs(overrides: Partial<SessionActivityInputs>): SessionActivityInputs {
  return {
    isReady: false,
    tasks: [],
    hasBackgroundShell: false,
    statusBadge: undefined,
    statusText: undefined,
    statusColorId: undefined,
    nowMs: NOW_MS,
    ...overrides,
  };
}

describe("sessionActivityDecoration", () => {
  it("is undefined when nothing applies", () => {
    expect(sessionActivityDecoration(inputs({}))).toBeUndefined();
  });

  it("marks a ready session with a dot, the ready color, and the ready label", () => {
    expect(sessionActivityDecoration(inputs({ isReady: true }))).toEqual({
      badge: "●",
      tooltip: "Ready to look at",
      colorId: "overseer.sessionReady",
    });
  });

  it("shows the agent count for subagents", () => {
    const decoration = sessionActivityDecoration(inputs({ tasks: agents(2) }));
    expect(decoration?.badge).toBe("2");
    expect(decoration?.tooltip).toBe("2 agents");
  });

  it("shows W for a monitor, a background shell task, or a waiting shell", () => {
    expect(sessionActivityDecoration(inputs({ tasks: [task("monitor")] }))?.badge).toBe("W");
    expect(sessionActivityDecoration(inputs({ tasks: [task("shell")] }))?.badge).toBe("W");
    expect(sessionActivityDecoration(inputs({ hasBackgroundShell: true }))?.badge).toBe("W");
  });

  it("shows Z for a pending wakeup", () => {
    const decoration = sessionActivityDecoration(inputs({ tasks: [task("wakeup")] }));
    expect(decoration?.badge).toBe("Z");
    expect(decoration?.tooltip).toBe("wakes in 4m");
  });

  it("prefers agents over watching over a wakeup", () => {
    const tasks = [task("wakeup"), task("monitor"), ...agents(1)];
    expect(sessionActivityDecoration(inputs({ tasks }))?.badge).toBe("1");
    expect(sessionActivityDecoration(inputs({ tasks: [task("wakeup"), task("monitor")] }))?.badge).toBe("W");
  });

  it("caps the agent count at 9", () => {
    expect(sessionActivityDecoration(inputs({ tasks: agents(12) }))?.badge).toBe("9");
  });

  it("joins ready and agents into one badge and one tooltip", () => {
    const decoration = sessionActivityDecoration(
      inputs({ isReady: true, tasks: [...agents(2), task("monitor")], statusBadge: "IP", statusText: "In Progress" }),
    );
    expect(decoration?.badge).toBe("●2");
    expect(decoration?.tooltip).toBe("Ready to look at · 2 agents · watching · In Progress");
  });

  it("falls back to the status badge, text, and color", () => {
    expect(
      sessionActivityDecoration(inputs({ statusBadge: "BL", statusText: "Blocked: waiting on QA", statusColorId: "overseer.statusRed" })),
    ).toEqual({ badge: "BL", tooltip: "Blocked: waiting on QA", colorId: "overseer.statusRed" });
  });

  it("lets ready override the status color, while background work keeps it", () => {
    const status = { statusBadge: "IP", statusColorId: "overseer.statusBlue" };
    expect(sessionActivityDecoration(inputs({ ...status, isReady: true }))?.colorId).toBe("overseer.sessionReady");
    expect(sessionActivityDecoration(inputs({ ...status, tasks: agents(1) }))?.colorId).toBe("overseer.statusBlue");
  });
});
