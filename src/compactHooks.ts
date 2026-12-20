import * as fs from "fs";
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

// Claude Code runs these hooks around every compaction; each one gets the session_id on stdin.
const COMPACT_HOOK_EVENTS = ["PreCompact", "PostCompact"] as const;
const HOOK_SCRIPT_NAME = "compact-hook.sh";
const MARKER_DIR_NAME = "compacting";
// A crash mid-compaction never runs PostCompact, so an old marker is ignored instead of leaving the icon stuck.
export const MAX_MARKER_AGE_MS = 10 * 60_000;


export interface CompactHookPaths {
  settingsFile: string;
  scriptFile: string;
  markerDir: string;
}

export function compactHookPaths(claudeHome: string): CompactHookPaths {
  const overseerDir = path.join(claudeHome, OVERSEER_DIR_NAME);
  return {
    settingsFile: path.join(claudeHome, "settings.json"),
    scriptFile: path.join(overseerDir, HOOK_SCRIPT_NAME),
    markerDir: path.join(overseerDir, MARKER_DIR_NAME),
  };
}

// No jq or node: the script has to run from any shell Claude Code starts.
export function hookScript(markerDir: string): string {
  return `#!/bin/sh
# Written by the Overseer VS Code extension. Marks a Claude Code session as compacting.
# An emoji in the summary would stop sed in another locale.
LC_ALL=C; export LC_ALL
marker_dir=${shellQuote(markerDir)}
session_id=$(tr -d '\\n' | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')
case "$session_id" in ''|*/*|.*) exit 0 ;; esac
mkdir -p "$marker_dir"
if [ "$1" = start ]; then
  : > "$marker_dir/$session_id"
else
  rm -f "$marker_dir/$session_id"
fi
exit 0
`;
}

// The installed script is a copy, so a newer Overseer must replace it.
export function refreshHookScript({ scriptFile, markerDir }: CompactHookPaths): boolean {
  if (!fs.existsSync(scriptFile) || fs.readFileSync(scriptFile, "utf8") === hookScript(markerDir)) {
    return false;
  }
  // A hook that starts meanwhile must not read half a script.
  const unfinishedFile = `${scriptFile}.${process.pid}`;
  fs.writeFileSync(unfinishedFile, hookScript(markerDir), { mode: 0o755 });
  fs.renameSync(unfinishedFile, scriptFile);
  return true;
}

export function hookCommand(scriptFile: string, phase: "start" | "end"): string {
  return `sh ${shellQuote(scriptFile)} ${phase}`;
}

export function hasCompactHooks(settings: ClaudeSettings): boolean {
  return COMPACT_HOOK_EVENTS.every((eventName) =>
    eventMatchers(settings, eventName).some((matcher) => isOverseerMatcher(matcher, HOOK_SCRIPT_NAME)),
  );
}

// Replaces any earlier Overseer entry, so a reinstall never doubles the hook.
export function withCompactHooks(settings: ClaudeSettings, scriptFile: string): ClaudeSettings {
  const cleanedSettings = withoutCompactHooks(settings);
  const hooks = { ...hooksObject(cleanedSettings) };
  for (const eventName of COMPACT_HOOK_EVENTS) {
    const phase = eventName === "PreCompact" ? "start" : "end";
    const overseerMatcher = { hooks: [{ type: "command", command: hookCommand(scriptFile, phase) }] };
    hooks[eventName] = [...eventMatchers(cleanedSettings, eventName), overseerMatcher];
  }
  return { ...cleanedSettings, hooks };
}

export function withoutCompactHooks(settings: ClaudeSettings): ClaudeSettings {
  return withoutOverseerMatchers(settings, COMPACT_HOOK_EVENTS, HOOK_SCRIPT_NAME);
}

export function compactingSessionIds(markerDir: string, nowMs: number): Set<string> {
  const sessionIds = new Set<string>();
  let markerNames: string[];
  try {
    markerNames = fs.readdirSync(markerDir);
  } catch {
    return sessionIds;
  }
  for (const markerName of markerNames) {
    try {
      const markerAgeMs = nowMs - fs.statSync(path.join(markerDir, markerName)).mtimeMs;
      if (markerAgeMs <= MAX_MARKER_AGE_MS) {
        sessionIds.add(markerName);
      }
    } catch {
      // PostCompact removed it between the listing and the stat.
    }
  }
  return sessionIds;
}
