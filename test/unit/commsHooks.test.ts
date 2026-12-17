import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { parseCommsEvents } from "../../src/commsEvents";
import {
  commsHookPaths,
  hasCommsHook,
  hookCommand,
  hookScript,
  MAX_EVENT_LINE_BYTES,
  withCommsHook,
  withoutCommsHook,
} from "../../src/commsHooks";

const SCRIPT_FILE = "/home/me/.claude/overseer/comms-hook.sh";
const OTHER_POST_TOOL_USE = { matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] };
const OVERSEER_MATCHER = { matcher: "SendMessage", hooks: [{ type: "command", command: hookCommand(SCRIPT_FILE) }] };

function sendPayload(message: unknown): string {
  return JSON.stringify({
    session_id: "sender-1",
    permission_mode: "auto",
    tool_name: "SendMessage",
    tool_input: { to: "peer", summary: "hi", message },
    tool_response: { success: true, msg_id: "m-1" },
  });
}

describe("comms hook settings", () => {
  it("adds the SendMessage hook once and keeps the user's own hooks and settings", () => {
    const settings = { model: "opus", hooks: { PostToolUse: [OTHER_POST_TOOL_USE], Stop: [] } };
    const installed = withCommsHook(withCommsHook(settings, SCRIPT_FILE), SCRIPT_FILE);

    expect(hasCommsHook(settings)).toBe(false);
    expect(hasCommsHook(installed)).toBe(true);
    expect(installed).toEqual({
      model: "opus",
      hooks: { PostToolUse: [OTHER_POST_TOOL_USE, OVERSEER_MATCHER], Stop: [] },
    });
  });

  it("removes only Overseer's entry and drops an empty event", () => {
    const installed = withCommsHook({ hooks: { PostToolUse: [OTHER_POST_TOOL_USE] } }, SCRIPT_FILE);
    expect(withoutCommsHook(installed)).toEqual({ hooks: { PostToolUse: [OTHER_POST_TOOL_USE] } });
    expect(withoutCommsHook(withCommsHook({}, SCRIPT_FILE))).toEqual({});
  });

  it("recognizes a Windows script path, so a reinstall adds no duplicate", () => {
    const windowsScriptFile = "C:\\Users\\me\\.claude\\overseer\\comms-hook.sh";
    const installed = withCommsHook({}, windowsScriptFile);

    expect(hasCommsHook(installed)).toBe(true);
    expect(withCommsHook(installed, windowsScriptFile)).toEqual(installed);
    expect(withoutCommsHook(installed)).toEqual({});
  });

  it("treats a malformed hooks value as empty", () => {
    expect(hasCommsHook({ hooks: "nope" })).toBe(false);
    expect(hasCommsHook(withCommsHook({ hooks: [] }, SCRIPT_FILE))).toBe(true);
  });
});

describe("comms hook script", () => {
  it("is plain sh that only appends and always exits 0", () => {
    const script = hookScript("/home/me/.claude/overseer/comms", "/home/me/.claude/overseer/comms/events.jsonl");
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    expect(script).toContain(`head -c ${MAX_EVENT_LINE_BYTES}`);
    expect(script).toContain(">> \"$events_file\"");
    expect(script).not.toMatch(/\bjq\b|\bnode\b/);
    expect(script.trimEnd().endsWith("exit 0")).toBe(true);
  });

  it("appends one parseable line per send and a cut-off line for a huge one", () => {
    const claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-comms-"));
    const paths = commsHookPaths(claudeHome);
    fs.mkdirSync(path.dirname(paths.scriptFile), { recursive: true });
    fs.writeFileSync(paths.scriptFile, hookScript(paths.eventsDir, paths.eventsFile));
    const beforeMs = Math.floor(Date.now() / 1000) * 1000;

    execFileSync("sh", [paths.scriptFile], { input: sendPayload("line one\nline two") });
    execFileSync("sh", [paths.scriptFile], { input: sendPayload("x".repeat(MAX_EVENT_LINE_BYTES * 2)) });

    const eventsText = fs.readFileSync(paths.eventsFile, "utf8");
    expect(eventsText.split("\n").filter(Boolean)).toHaveLength(2);
    const sendEvents = parseCommsEvents(eventsText);
    expect(sendEvents).toHaveLength(1);
    expect(sendEvents[0].text).toBe("line one\nline two");
    expect(sendEvents[0].atMs).toBeGreaterThanOrEqual(beforeMs);
  });
});
