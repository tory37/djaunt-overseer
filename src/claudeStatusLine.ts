import { ClaudeSettings, shellQuote } from "./claudeHooks";
import { jsonObjectOf } from "./usageLimits";

export const LIMITS_SCRIPT_NAME = "claude-limits.sh";

export interface LimitsScriptPaths {
  scriptFile: string;
  limitsDir: string;
}

// Gives its input on unchanged, then keeps the session's limits and nothing else from it. Claude runs a status line again without a new
// answer from the API, with the old numbers, so a file is replaced only once the session's API time has moved on.
export const LIMITS_SCRIPT = `#!/bin/sh
# Written by the Overseer VS Code extension. Keeps Claude's usage limits for Overseer's usage view.
trap '' PIPE
umask 077
input=$(cat)
printf '%s\\n' "$input" 2>/dev/null
exec >/dev/null 2>&1
case $input in *'"rate_limits"'*) ;; *) exit 0 ;; esac
compact=$(printf '%s' "$input" | tr -d ' \\t\\r\\n')

session=\${compact#*'"session_id":"'}
session=\${session%%'"'*}
case $session in '' | *[!0-9a-zA-Z-]*) exit 0 ;; esac
api_ms=\${compact#*'"total_api_duration_ms":'}
api_ms=\${api_ms%%[!0-9.]*}
case $api_ms in '' | *[!0-9.]*) exit 0 ;; esac
limits=\${compact#*'"rate_limits":{'}
[ "$limits" = "$compact" ] && exit 0

found=
for name in five_hour seven_day; do
  window=\${limits#*"\\"$name\\":{"}
  [ "$window" = "$limits" ] && continue
  window=\${window%%\\}*}
  case $window in '' | *[!a-z0-9_.,:\\"-]*) continue ;; esac
  found="$found,\\"$name\\":{$window}"
done
[ -n "$found" ] || exit 0

limits_dir=$1
limits_file=$limits_dir/$session.json
previous=
[ -f "$limits_file" ] && IFS= read -r previous < "$limits_file"
case $previous in "{\\"api_ms\\":$api_ms,"*) exit 0 ;; esac
[ -d "$limits_dir" ] || mkdir -p "$limits_dir" || exit 0
printf '{"api_ms":%s,"measured_at":%s%s}\\n' "$api_ms" "$(date +%s)" "$found" > "$limits_file.$$" && mv -f "$limits_file.$$" "$limits_file"
exit 0
`;

function posixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function scriptCommand({ scriptFile, limitsDir }: LimitsScriptPaths): string {
  return `sh ${shellQuote(posixPath(scriptFile))} ${shellQuote(posixPath(limitsDir))}`;
}

// Claude's own shell still runs the user's command, with the same input, output and exit code. Without the script, cat gives the input on.
function commandPrefix(paths: LimitsScriptPaths): string {
  return `{ ${scriptCommand(paths)} 2>/dev/null || cat; } | eval `;
}

function silentCommand(paths: LimitsScriptPaths): string {
  return `${scriptCommand(paths)} >/dev/null 2>&1 || :`;
}

export function keepsLimits(statusLine: unknown): boolean {
  const command = jsonObjectOf(statusLine)?.command;
  return typeof command === "string" && command.includes(LIMITS_SCRIPT_NAME);
}

// Undefined leaves the status line as it is: it keeps the limits already, or it is one we can't run.
export function statusLineKeepingLimits(statusLine: unknown, paths: LimitsScriptPaths): Record<string, unknown> | undefined {
  if (statusLine === undefined) {
    return { type: "command", command: silentCommand(paths) };
  }
  const ownLine = jsonObjectOf(statusLine);
  if (ownLine?.type !== "command" || typeof ownLine.command !== "string" || ownLine.command.trim() === "" || keepsLimits(ownLine)) {
    return undefined;
  }
  return { ...ownLine, command: `${commandPrefix(paths)}${shellQuote(ownLine.command)}` };
}

// The opt-in change to ~/.claude/settings.json for sessions outside the host. Nothing calls these two yet: the user must approve it first.
// The caller writes LIMITS_SCRIPT to paths.scriptFile, and must not do this on Windows without Git Bash, because PowerShell can't run it.
export function withLimitsStatusLine(settings: ClaudeSettings, paths: LimitsScriptPaths): ClaudeSettings | undefined {
  const statusLine = statusLineKeepingLimits(settings.statusLine, paths);
  return statusLine === undefined ? undefined : { ...settings, statusLine };
}

export function withoutLimitsStatusLine(settings: ClaudeSettings, paths: LimitsScriptPaths): ClaudeSettings {
  const statusLine = jsonObjectOf(settings.statusLine);
  const command = statusLine?.command;
  if (typeof command !== "string") {
    return settings;
  }
  if (command === silentCommand(paths)) {
    const { statusLine: _ownLine, ...otherSettings } = settings;
    return otherSettings;
  }
  const prefix = commandPrefix(paths);
  if (!command.startsWith(`${prefix}'`) || !command.endsWith("'")) {
    return settings;
  }
  const userCommand = command.slice(prefix.length + 1, -1).replace(/'\\''/g, "'");
  return { ...settings, statusLine: { ...statusLine, command: userCommand } };
}
