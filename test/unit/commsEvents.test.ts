import { describe, expect, it } from "vitest";
import {
  eventLineAtMs,
  eventLinesWithinRetention,
  isUnreadableEventLine,
  MAX_EVENT_TEXT_CHARS,
  parseCommsEventLine,
  parseCommsEvents,
} from "../../src/commsEvents";

const AT_MS = 1_797_529_020_000;

function eventLine(payloadChanges: Record<string, unknown> = {}, toolInputChanges: Record<string, unknown> = {}): string {
  const payload = {
    session_id: "86407490-895a-46c1-becc-f8de4d32e145",
    permission_mode: "auto",
    hook_event_name: "PostToolUse",
    tool_name: "SendMessage",
    tool_input: { to: "Agent Comms", summary: "hook spike test message", message: "hook spike test", ...toolInputChanges },
    tool_response: { success: true, msg_id: "91cb7800" },
    ...payloadChanges,
  };
  return JSON.stringify({ ts: AT_MS, payload });
}

describe("parseCommsEventLine", () => {
  it("reads a SendMessage with a string message", () => {
    expect(parseCommsEventLine(eventLine())).toEqual({
      atMs: AT_MS,
      fromSessionId: "86407490-895a-46c1-becc-f8de4d32e145",
      fromPermissionMode: "auto",
      to: "Agent Comms",
      summary: "hook spike test message",
      text: "hook spike test",
      wantsIdleNotice: false,
      msgId: "91cb7800",
      delivered: true,
    });
  });

  it("shows a structured message as JSON and reads the idle notice flag", () => {
    const sendEvent = parseCommsEventLine(eventLine({}, { message: { type: "shutdown_request", reason: "done" }, notify_when_idle: true }));
    expect(sendEvent?.text).toBe('{"type":"shutdown_request","reason":"done"}');
    expect(sendEvent?.wantsIdleNotice).toBe(true);
  });

  it("caps long text", () => {
    const sendEvent = parseCommsEventLine(eventLine({}, { message: "y".repeat(MAX_EVENT_TEXT_CHARS + 50) }));
    expect(sendEvent?.text).toHaveLength(MAX_EVENT_TEXT_CHARS + 1);
    expect(sendEvent?.text.endsWith("…")).toBe(true);
  });

  it("marks a failed send as not delivered", () => {
    expect(parseCommsEventLine(eventLine({ tool_response: { success: false } }))?.delivered).toBe(false);
    expect(parseCommsEventLine(eventLine({ tool_response: "error text" }))?.delivered).toBe(false);
  });

  it("skips other tools, missing fields, and envelopes without a time", () => {
    expect(parseCommsEventLine(eventLine({ tool_name: "Bash" }))).toBeUndefined();
    expect(parseCommsEventLine(eventLine({ session_id: 7 }))).toBeUndefined();
    expect(parseCommsEventLine(eventLine({}, { to: "" }))).toBeUndefined();
    expect(parseCommsEventLine(JSON.stringify({ payload: JSON.parse(eventLine()).payload }))).toBeUndefined();
  });
});

describe("parseCommsEvents", () => {
  it("skips blank, invalid, and cut-off lines", () => {
    const fullLine = eventLine();
    const eventsText = ["", "not json", fullLine.slice(0, 80), fullLine, "  "].join("\n");
    expect(parseCommsEvents(eventsText)).toHaveLength(1);
  });
});

describe("unreadable and retained lines", () => {
  it("flags a cut-off line but not a blank one or a whole one from another tool", () => {
    const cutLine = eventLine().slice(0, 60);
    expect(isUnreadableEventLine(cutLine)).toBe(true);
    expect(eventLineAtMs(cutLine)).toBe(AT_MS);
    expect(isUnreadableEventLine("  ")).toBe(false);
    expect(isUnreadableEventLine(eventLine({ tool_name: "Bash" }))).toBe(false);
  });

  it("keeps lines within retention, cut-off ones included, and drops old and untimed ones", () => {
    const dayMs = 24 * 60 * 60_000;
    const oldLine = JSON.stringify({ ts: AT_MS - dayMs - 1, payload: {} });
    const cutLine = eventLine().slice(0, 60);
    const text = [oldLine, eventLine(), cutLine, "not json", ""].join("\n");
    expect(eventLinesWithinRetention(text, AT_MS, dayMs)).toEqual([eventLine(), cutLine]);
  });
});
