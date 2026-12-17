import * as path from "path";
import {
  ClaudeSettings,
  eventMatchers,
  hooksObject,
  isOverseerMatcher,
  OVERSEER_DIR_NAME,
  shellQuote,
  withoutOverseerMatchers,
} from "./claudeHooks";

const COMMS_HOOK_EVENT = "PostToolUse";
const SEND_MESSAGE_TOOL_MATCHER = "SendMessage";
const HOOK_SCRIPT_NAME = "comms-hook.sh";
const EVENTS_DIR_NAME = "comms";
const EVENTS_FILE_NAME = "events.jsonl";
// A message can run to about a million characters; a line cut here is invalid JSON, so the parser skips it.
export const MAX_EVENT_LINE_BYTES = 64 * 1024;

export interface CommsHookPaths {
  settingsFile: string;
  scriptFile: string;
  eventsDir: string;
  eventsFile: string;
}

export function commsHookPaths(claudeHome: string): CommsHookPaths {
  const overseerDir = path.join(claudeHome, OVERSEER_DIR_NAME);
  const eventsDir = path.join(overseerDir, EVENTS_DIR_NAME);
  return {
    settingsFile: path.join(claudeHome, "settings.json"),
    scriptFile: path.join(overseerDir, HOOK_SCRIPT_NAME),
    eventsDir,
    eventsFile: path.join(eventsDir, EVENTS_FILE_NAME),
  };
}

// No jq or node, and it must never block Claude: it only appends one line and always exits 0.
// Each line is {"ts":<epoch ms>,"payload":<hook input>}; macOS date has no milliseconds, so ts is seconds * 1000.
export function hookScript(eventsDir: string, eventsFile: string): string {
  return `#!/bin/sh
# Written by the Overseer VS Code extension. Records each SendMessage call for the Connect view.
events_dir=${shellQuote(eventsDir)}
events_file=${shellQuote(eventsFile)}
mkdir -p "$events_dir" 2>/dev/null || exit 0
event_line=$( { printf '{"ts":%s000,"payload":' "$(date +%s)"; tr -d '\\r\\n'; printf '}'; } | head -c ${MAX_EVENT_LINE_BYTES} )
printf '%s\\n' "$event_line" >> "$events_file" 2>/dev/null
exit 0
`;
}

export function hookCommand(scriptFile: string): string {
  return `sh ${shellQuote(scriptFile)}`;
}

export function hasCommsHook(settings: ClaudeSettings): boolean {
  return eventMatchers(settings, COMMS_HOOK_EVENT).some((matcher) => isOverseerMatcher(matcher, HOOK_SCRIPT_NAME));
}

// Replaces any earlier Overseer entry, so a reinstall never doubles the hook.
export function withCommsHook(settings: ClaudeSettings, scriptFile: string): ClaudeSettings {
  const cleanedSettings = withoutCommsHook(settings);
  const overseerMatcher = {
    matcher: SEND_MESSAGE_TOOL_MATCHER,
    hooks: [{ type: "command", command: hookCommand(scriptFile) }],
  };
  const hooks = {
    ...hooksObject(cleanedSettings),
    [COMMS_HOOK_EVENT]: [...eventMatchers(cleanedSettings, COMMS_HOOK_EVENT), overseerMatcher],
  };
  return { ...cleanedSettings, hooks };
}

export function withoutCommsHook(settings: ClaudeSettings): ClaudeSettings {
  return withoutOverseerMatchers(settings, [COMMS_HOOK_EVENT], HOOK_SCRIPT_NAME);
}
