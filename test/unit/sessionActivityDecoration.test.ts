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
    linkedPeerNames: [],
    nowMs: NOW_MS,
    ...overrides,
  };
}

describe("sessionActivityDecoration", () => {
  it("is undefined when nothing applies", () => {
    expect(sessionActivityDecoration(inputs({}))).toBeUndefined();
  });

  it("marks a ready session with the ready color and label, without a badge", () => {
    expect(sessionActivityDecoration(inputs({ isReady: true }))).toEqual({
      badge: undefined,
      tooltip: "Ready to look at",
      colorId: "overseer.sessionReady",
    });
  });

  it("keeps the status badge while agents, watching, or a wakeup run", () => {
    const tasks = [task("wakeup"), task("monitor"), ...agents(2)];
    const decoration = sessionActivityDecoration(inputs({ tasks, hasBackgroundShell: true, statusBadge: "QA" }));
    expect(decoration?.badge).toBe("QA");
    expect(decoration?.tooltip).toBe("2 agents · watching · wakes in 4m");
  });

  it("has no badge for background work without a status", () => {
    expect(sessionActivityDecoration(inputs({ tasks: agents(1) }))).toEqual({
      badge: undefined,
      tooltip: "1 agent",
      colorId: undefined,
    });
  });

  it("joins ready, background work, and the status into one tooltip", () => {
    const decoration = sessionActivityDecoration(
      inputs({ isReady: true, tasks: [...agents(2), task("monitor")], statusBadge: "IP", statusText: "In Progress" }),
    );
    expect(decoration?.badge).toBe("IP");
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
