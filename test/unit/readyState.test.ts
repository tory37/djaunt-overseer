import { describe, expect, it } from "vitest";
import { LiveStatus } from "../../src/liveParse";
import { LiveTransitions } from "../../src/liveTransitions";
import { nextReadyIds, ReadyInputs, readyIdsAfterFocus } from "../../src/readyState";

const NO_TRANSITIONS: LiveTransitions = { becameIdle: [], leftIdle: [] };

function inputs(overrides: Partial<ReadyInputs>): ReadyInputs {
  return {
    readyIds: [],
    transitions: NO_TRANSITIONS,
    currentStatuses: new Map<string, LiveStatus>(),
    focusedSessionId: undefined,
    backgroundShellIds: new Set<string>(),
    ...overrides,
  };
}

describe("nextReadyIds", () => {
  it("marks a session that finished a turn while you looked elsewhere", () => {
    const next = nextReadyIds(inputs({
      transitions: { becameIdle: ["a"], leftIdle: [] },
      currentStatuses: new Map([["a", "idle"]]),
      focusedSessionId: "b",
    }));

    expect(next).toEqual(["a"]);
  });

  it("doesn't mark the session you are looking at", () => {
    const next = nextReadyIds(inputs({
      transitions: { becameIdle: ["a"], leftIdle: [] },
      currentStatuses: new Map([["a", "idle"]]),
      focusedSessionId: "a",
    }));

    expect(next).toEqual([]);
  });

  it("doesn't mark a session that waits on a background shell", () => {
    const next = nextReadyIds(inputs({
      transitions: { becameIdle: ["a"], leftIdle: [] },
      currentStatuses: new Map([["a", "idle"]]),
      backgroundShellIds: new Set(["a"]),
    }));

    expect(next).toEqual([]);
  });

  it("keeps ready sessions that are still idle and adds new ones once", () => {
    const next = nextReadyIds(inputs({
      readyIds: ["a"],
      transitions: { becameIdle: ["a", "b"], leftIdle: [] },
      currentStatuses: new Map([["a", "idle"], ["b", "idle"]]),
    }));

    expect(next).toEqual(["a", "b"]);
  });

  it("clears a ready session once you look at it", () => {
    const next = nextReadyIds(inputs({
      readyIds: ["a", "b"],
      currentStatuses: new Map([["a", "idle"], ["b", "idle"]]),
      focusedSessionId: "a",
    }));

    expect(next).toEqual(["b"]);
  });

  it("clears a ready session that went busy again", () => {
    const next = nextReadyIds(inputs({
      readyIds: ["a"],
      transitions: { becameIdle: [], leftIdle: ["a"] },
      currentStatuses: new Map([["a", "busy"]]),
    }));

    expect(next).toEqual([]);
  });

  it("clears a ready session that left the live set", () => {
    const next = nextReadyIds(inputs({
      readyIds: ["a", "b"],
      transitions: { becameIdle: [], leftIdle: ["a"] },
      currentStatuses: new Map([["b", "idle"]]),
    }));

    expect(next).toEqual(["b"]);
  });

  it("returns the same ids in the same order when nothing changed", () => {
    const readyIds = ["b", "a"];

    expect(nextReadyIds(inputs({ readyIds, currentStatuses: new Map([["a", "idle"], ["b", "idle"]]) }))).toEqual(["b", "a"]);
  });
});

describe("readyIdsAfterFocus", () => {
  it("clears only the focused session", () => {
    expect(readyIdsAfterFocus(["a", "b"], "a")).toEqual(["b"]);
    expect(readyIdsAfterFocus(["a", "b"], undefined)).toEqual(["a", "b"]);
  });
});
