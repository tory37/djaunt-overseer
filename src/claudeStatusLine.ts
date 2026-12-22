import { jsonObjectOf } from "./usageLimits";

export const LIMITS_SCRIPT_NAME = "claude-limits.sh";

export interface LimitsScriptPaths {
  scriptFile: string;
  limitsDir: string;
  // Holds the user's own status line command, which no quoting could carry safely through both shells.
  ownCommandFile: string;
}

export interface StatusLineWithLimits {
  statusLine: Record<string, unknown>;
  ownCommand: string | undefined;
}

// Keeps the session's limits, context use and model, and nothing else of its input, then runs the user's own status line on that input.
// Claude runs a status line again without a new answer from the API, with the old numbers, so the limits are replaced only
// once the session's API time has moved on. On Windows, Claude can run a status line in PowerShell, and the user's own must run in the same shell.
export const LIMITS_SCRIPT = `#!/bin/sh
# Written by the Overseer VS Code extension. Keeps Claude's usage limits, context use and model for Overseer.
input=$(cat)

keep_if_new() {
  previous=
  [ -f "$1" ] && IFS= read -r previous < "$1"
  [ "$previous" = "$2" ] || { printf '%s\\n' "$2" > "$1.$$" && mv -f "$1.$$" "$1"; }
}

keep_model() {
  model=\${compact#*'"model":{'}
  [ "$model" = "$compact" ] && return
  model=\${model%%\\}*}
  id=\${model#*'"id":"'}
  [ "$id" = "$model" ] && return
  id=\${id%%'"'*}
  case $id in '' | *[!][a-zA-Z0-9._:/-]*) return ;; esac
  keep_if_new "$1" "{\\"id\\":\\"$id\\"}"
}

# A compaction empties the context without a new answer, so this doesn't wait for one.
keep_context() {
  context=\${compact#*'"context_window":{'}
  [ "$context" = "$compact" ] && return
  used=\${context#*'"used_percentage":'}
  used=\${used%%[!0-9.]*}
  tokens=\${context#*'"total_input_tokens":'}
  tokens=\${tokens%%[!0-9]*}
  if [ -z "$used" ] || [ -z "$tokens" ]; then
    rm -f "$1"
    return
  fi
  keep_if_new "$1" "{\\"used_percentage\\":$used,\\"tokens\\":$tokens}"
}

keep_numbers() {
  umask 077
  compact=$(printf '%s' "$input" | tr -d ' \\t\\r\\n')
  session=\${compact#*'"session_id":"'}
  session=\${session%%'"'*}
  case $session in '' | *[!0-9a-zA-Z-]*) return ;; esac
  [ -d "$1" ] || mkdir -p "$1" || return
  keep_context "$1/$session.context.json"
  keep_model "$1/$session.model.json"
  api_ms=\${compact#*'"total_api_duration_ms":'}
  api_ms=\${api_ms%%[!0-9.]*}
  case $api_ms in '' | *[!0-9.]*) return ;; esac

  found=
  limits=\${compact#*'"rate_limits":{'}
  if [ "$limits" != "$compact" ]; then
    for name in five_hour seven_day; do
      window=\${limits#*"\\"$name\\":{"}
      [ "$window" = "$limits" ] && continue
      window=\${window%%\\}*}
      case $window in '' | *[!a-z0-9_.,:\\"-]*) continue ;; esac
      found="$found,\\"$name\\":{$window}"
    done
  fi
  [ -n "$found" ] || return

  limits_file=$1/$session.json
  previous=
  [ -f "$limits_file" ] && IFS= read -r previous < "$limits_file"
  case $previous in "{\\"api_ms\\":$api_ms,"*) return ;; esac
  printf '{"api_ms":%s,"measured_at":%s%s}\\n' "$api_ms" "$(date +%s)" "$found" > "$limits_file.$$" && mv -f "$limits_file.$$" "$limits_file"
}
(keep_numbers "$1") >/dev/null 2>&1

[ -n "$2" ] || exit 0
own_command=$(cat "$2") || exit 0
# Only PowerShell gives this a value.
if [ -n "$3" ]; then
  for name in pwsh powershell; do
    if [ -f "$3/$name.exe" ]; then
      printf '%s\\n' "$input" | MSYS2_ARG_CONV_EXCL='*' "$3/$name.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "\\$env:MSYS2_ARG_CONV_EXCL = \\$null; $own_command"
      exit
    fi
  done
fi
printf '%s\\n' "$input" | eval "$own_command"
`;

function doubleQuoted(filePath: string): string {
  const posixPath = filePath.replace(/\\/g, "/");
  // These would end the quotes or be replaced, in sh or in PowerShell.
  if (/["$`\u201c\u201d\u201e\r\n]/.test(posixPath)) {
    throw new Error("The path can't be quoted for both shells");
  }
  return `"${posixPath}"`;
}

export function keepsLimits(statusLine: unknown): boolean {
  const command = jsonObjectOf(statusLine)?.command;
  return typeof command === "string" && command.includes(LIMITS_SCRIPT_NAME);
}

// Undefined leaves the status line as it is: it keeps the limits already, or it is one we can't run. The command means the same in sh and
// in PowerShell, except that only PowerShell replaces $PSHOME. The caller writes the script and ownCommand to their files.
export function statusLineKeepingLimits(statusLine: unknown, paths: LimitsScriptPaths): StatusLineWithLimits | undefined {
  const keepCommand = `sh ${doubleQuoted(paths.scriptFile)} ${doubleQuoted(paths.limitsDir)}`;
  if (statusLine === undefined) {
    return { statusLine: { type: "command", command: keepCommand }, ownCommand: undefined };
  }
  const ownLine = jsonObjectOf(statusLine);
  if (ownLine?.type !== "command" || typeof ownLine.command !== "string" || ownLine.command.trim() === "" || keepsLimits(ownLine)) {
    return undefined;
  }
  return {
    statusLine: { ...ownLine, command: `${keepCommand} ${doubleQuoted(paths.ownCommandFile)} "$PSHOME"` },
    ownCommand: ownLine.command,
  };
}
