import { describe, expect, it } from "vitest";
import { MAX_EVENT_TEXT_CHARS, parseCommsEventLine, parseCommsEvents } from "../../src/commsEvents";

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
