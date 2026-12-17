import { describe, expect, it } from "vitest";
import {
  defaultBadge,
  DEFAULT_SESSION_STATUSES,
  doneStatusOf,
  INACTIVE_LABEL_COLOR_ID,
  parseSessionStatuses,
  sessionLabelColorId,
  statusColorId,
  statusIdFor,
  statusOfSession,
} from "../../src/sessionStatuses";

describe("parseSessionStatuses", () => {
  it("uses the defaults when the setting isn't a list, and keeps an empty list empty", () => {
    expect(parseSessionStatuses(undefined)).toEqual(DEFAULT_SESSION_STATUSES);
    expect(parseSessionStatuses("Todo")).toEqual(DEFAULT_SESSION_STATUSES);
    expect(parseSessionStatuses([])).toEqual([]);
  });

  it("drops nameless entries and falls back on bad fields", () => {
    expect(
      parseSessionStatuses([
        { name: "  " },
        null,
        { name: "Blocked on QA", color: "chartreuse", icon: "Not An Icon" },
        { id: "x", name: "Ship", color: "green", icon: "rocket", badge: "SHIP" },
      ]),
    ).toEqual([
      { id: "blocked-on-qa", name: "Blocked on QA", color: "gray", icon: "circle-filled", badge: "BO", asksReason: false, done: false },
      { id: "x", name: "Ship", color: "green", icon: "rocket", badge: "SH", asksReason: false, done: false },
    ]);
  });

  it("keeps an empty badge, and makes duplicate ids unique", () => {
    expect(
      parseSessionStatuses([
        { id: "todo", name: "Todo", badge: "" },
        { id: "todo", name: "Todo again" },
      ]).map((status) => [status.id, status.badge]),
    ).toEqual([
      ["todo", ""],
      ["todo-2", "TA"],
    ]);
  });
});

describe("asking for a reason", () => {
  it("ships Blocked as the one default that asks", () => {
    const asking = DEFAULT_SESSION_STATUSES.filter((status) => status.asksReason).map((status) => status.id);
    expect(asking).toEqual(["blocked"]);
  });

  it("keeps asksReason only when it is exactly true", () => {
    const parsed = parseSessionStatuses([
      { name: "A", asksReason: true },
      { name: "B", asksReason: "yes" },
      { name: "C" },
    ]);
    expect(parsed.map((status) => status.asksReason)).toEqual([true, false, false]);
  });
});

describe("the done status", () => {
  it("ships Done as the one default marked done", () => {
    expect(DEFAULT_SESSION_STATUSES.filter((status) => status.done).map((status) => status.id)).toEqual(["done"]);
    expect(doneStatusOf(DEFAULT_SESSION_STATUSES)?.id).toBe("done");
  });

  it("keeps done only when it is exactly true, and finds the first one", () => {
    const parsed = parseSessionStatuses([{ name: "A", done: "yes" }, { name: "B", done: true }, { name: "C", done: true }]);
    expect(parsed.map((status) => status.done)).toEqual([false, true, true]);
    expect(doneStatusOf(parsed)?.id).toBe("b");
    expect(doneStatusOf(parseSessionStatuses([{ name: "A" }]))).toBeUndefined();
  });
});

describe("status helpers", () => {
  it("slugs a name into a free id", () => {
    expect(statusIdFor("AI Review!", [])).toBe("ai-review");
    expect(statusIdFor("AI Review", ["ai-review", "ai-review-2"])).toBe("ai-review-3");
    expect(statusIdFor("???", [])).toBe("status");
  });

  it("makes badges from initials, or the start of a single word", () => {
    expect(defaultBadge("Ready to Ship")).toBe("RT");
    expect(defaultBadge("triage")).toBe("TR");
  });

  it("names the palette color id", () => {
    expect(statusColorId("purple")).toBe("overseer.statusPurple");
  });

  it("finds a session's status, and ignores one deleted from the setting", () => {
    const assignments = { a: "triage", b: "gone" };
    expect(statusOfSession("a", assignments, DEFAULT_SESSION_STATUSES)?.name).toBe("Triage");
    expect(statusOfSession("b", assignments, DEFAULT_SESSION_STATUSES)).toBeUndefined();
    expect(statusOfSession("c", assignments, DEFAULT_SESSION_STATUSES)).toBeUndefined();
  });
});

describe("sessionLabelColorId", () => {
  it("colors an open terminal's label like the running icon", () => {
    expect(sessionLabelColorId(undefined, true, true)).toBe("overseer.sessionRunning");
    expect(sessionLabelColorId(undefined, true, false)).toBe("overseer.sessionRunning");
  });

  it("leaves a live session with no terminal here plain", () => {
    expect(sessionLabelColorId(undefined, false, true)).toBeUndefined();
  });

  it("lets a marked status win on a live row", () => {
    expect(sessionLabelColorId("red", true, false)).toBe("overseer.statusRed");
    expect(sessionLabelColorId("red", false, true)).toBe("overseer.statusRed");
  });

  it("grays out a row that isn't live, marked status or not", () => {
    expect(sessionLabelColorId(undefined, false, false)).toBe(INACTIVE_LABEL_COLOR_ID);
    expect(sessionLabelColorId("red", false, false)).toBe(INACTIVE_LABEL_COLOR_ID);
  });
});
