import { describe, expect, it } from "vitest";
import { isAgentWorking } from "../../src/agentWorking";
import type { LiveStatus } from "../../src/liveParse";

const statuses = (entries: [string, LiveStatus][]) => new Map(entries);

describe("isAgentWorking", () => {
  it("is working when the focused session is busy", () => {
    expect(isAgentWorking(statuses([["focused", "busy"], ["other", "idle"]]), "focused")).toBe(true);
  });

  it("follows the focused session even when another one is busy", () => {
    expect(isAgentWorking(statuses([["focused", "idle"], ["other", "busy"]]), "focused")).toBe(false);
  });

  it("counts any busy session when none is focused", () => {
    expect(isAgentWorking(statuses([["first", "idle"], ["second", "busy"]]), undefined)).toBe(true);
  });

  it("is not working when every session is idle", () => {
    expect(isAgentWorking(statuses([["first", "idle"], ["second", "background"]]), undefined)).toBe(false);
    expect(isAgentWorking(statuses([]), undefined)).toBe(false);
  });
});
