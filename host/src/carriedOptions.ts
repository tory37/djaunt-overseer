import { execFile } from "child_process";
import * as path from "path";
import { promisify } from "util";

const SHELL_CHECK_TIMEOUT_MS = 10_000;
const BYPASS_MODE = "bypassPermissions";
const MANUAL_MODES = ["default", "manual"];
const RESTRICTED_MODES = ["plan", "acceptEdits", "dontAsk"];

type OptionRule = "keepFlag" | "keepValue" | "keepValues" | "dropFlag" | "dropValue" | "dropOptionalValue" | "bypass" | "mode";

// "keepValues" takes every word up to the next option, as Claude does.
// Claude restores the model and the permission mode by itself, also when they were changed after the start.
const OPTION_RULES: Record<string, OptionRule> = {
  "--add-dir": "keepValues",
  "--advisor": "keepValue",
  "--agent": "keepValue",
  "--agents": "keepValue",
  "--allow-dangerously-skip-permissions": "keepFlag",
  "--allowed-tools": "keepValues",
  "--allowedTools": "keepValues",
  "--append-system-prompt": "keepValue",
  "--append-system-prompt-file": "keepValue",
  "--autocompact": "keepValue",
  "--ax-screen-reader": "keepFlag",
  "--bare": "keepFlag",
  "--channels": "keepValues",
  "--chrome": "keepFlag",
  "--disable-slash-commands": "keepFlag",
  "--disallowed-tools": "keepValues",
  "--disallowedTools": "keepValues",
  "--effort": "keepValue",
  "--fallback-model": "keepValue",
  "--ide": "keepFlag",
  "--mcp-config": "keepValues",
  "--no-chrome": "keepFlag",
  "--plugin-dir": "keepValue",
  "--plugin-url": "keepValue",
  "--restricted": "keepFlag",
  "--safe-mode": "keepFlag",
  "--setting-sources": "keepValue",
  "--settings": "keepValue",
  "--strict-mcp-config": "keepFlag",
  "--system-prompt": "keepValue",
  "--system-prompt-file": "keepValue",
  "--system-prompt-snapshot": "keepValue",
  "--teammate-mode": "keepValue",
  "--tools": "keepValues",
  "--verbose": "keepFlag",
  "--continue": "dropFlag",
  "-c": "dropFlag",
  "--debug": "dropFlag",
  "--fork-session": "dropFlag",
  "--tmux": "dropFlag",
  "--debug-file": "dropValue",
  "--model": "dropValue",
  "--name": "dropValue",
  "-n": "dropValue",
  "--session-id": "dropValue",
  "--from-pr": "dropOptionalValue",
  "--rc": "dropOptionalValue",
  "--remote-control": "dropOptionalValue",
  "--resume": "dropOptionalValue",
  "-r": "dropOptionalValue",
  "--worktree": "dropOptionalValue",
  "-w": "dropOptionalValue",
  "--dangerously-skip-permissions": "bypass",
  "--permission-mode": "mode",
};

export interface CarriedOptions {
  words: string[];
  startMode: string | undefined;
}

// Claude runs as its own program, or as a script in Node when npm installed it. An update renames a running claude.exe, to claude.exe.old.<time>.<pid>.
export function claudeArgumentsOf(programPath: string, commandLine: string[]): string[] | undefined {
  const programName = path.win32.basename(programPath).toLowerCase();
  if (/^claude\.exe(\.old(\.\d+)*)?$/.test(programName)) {
    return commandLine.slice(1);
  }
  const isClaudeScript = /[\\/]@anthropic-ai[\\/]claude-code[\\/][^\\/]+\.(js|mjs|cjs)$/i.test(commandLine[1] ?? "");
  return programName === "node.exe" && isClaudeScript ? commandLine.slice(2) : undefined;
}

// Undefined when an option is unknown: leaving it out could lift a limit it set.
export function carriedOptionsOf(claudeArguments: string[]): CarriedOptions | undefined {
  const words: string[] = [];
  let startMode: string | undefined;
  let index = 0;
  const isNextAValue = (): boolean => index < claudeArguments.length && !claudeArguments[index].startsWith("-");
  while (index < claudeArguments.length) {
    const argument = claudeArguments[index++];
    if (argument === "--") {
      break;
    }
    if (!argument.startsWith("-")) {
      continue;
    }
    const equalsIndex = argument.startsWith("--") ? argument.indexOf("=") : -1;
    const name = equalsIndex === -1 ? argument : argument.slice(0, equalsIndex);
    const joinedValue = equalsIndex === -1 ? undefined : argument.slice(equalsIndex + 1);
    const rule = Object.hasOwn(OPTION_RULES, name) ? OPTION_RULES[name] : undefined;
    switch (rule) {
      case "keepFlag":
        words.push(argument);
        break;
      case "keepValue": {
        const value = joinedValue ?? claudeArguments[index++];
        if (value === undefined) {
          return undefined;
        }
        words.push(`${name}=${value}`);
        break;
      }
      case "keepValues": {
        words.push(name, ...(joinedValue === undefined ? [] : [joinedValue]));
        while (isNextAValue()) {
          words.push(claudeArguments[index++]);
        }
        break;
      }
      case "dropFlag":
        break;
      case "dropValue":
        index += joinedValue === undefined ? 1 : 0;
        break;
      case "dropOptionalValue":
        index += joinedValue === undefined && isNextAValue() ? 1 : 0;
        break;
      case "bypass":
        startMode = BYPASS_MODE;
        break;
      case "mode": {
        const mode = joinedValue ?? claudeArguments[index++];
        startMode = startMode === BYPASS_MODE ? startMode : mode;
        break;
      }
      default:
        return undefined;
    }
  }
  return { words, startMode };
}

// Claude would start a manual session in the settings' default mode, which can allow more, and a bypassing one without its bypass.
export function resumeWords({ words, startMode }: CarriedOptions, lastMode = startMode): string[] {
  if (lastMode !== undefined && MANUAL_MODES.includes(lastMode)) {
    return ["--permission-mode", "default", ...words];
  }
  // Some settings make Claude resume a plan session in the default mode.
  if (lastMode !== undefined && RESTRICTED_MODES.includes(lastMode)) {
    return ["--permission-mode", lastMode, ...words];
  }
  // A mode that came from the start, and not from the chat, is one that Claude can't restore by itself.
  const isOnlyFromStart = lastMode !== undefined && lastMode === startMode;
  return isOnlyFromStart ? ["--permission-mode", lastMode, ...words] : words;
}

// Unlike quoteForShell, this keeps line breaks, which a system prompt can have.
export function quotedWords(words: string[]): string {
  return words.map((word) => ` '${word.replace(/'/g, `'\\''`)}'`).join("");
}

// Git Bash rewrites words that look like paths before it starts a Windows program, which could change a permission rule.
export async function doWordsSurviveShell(loginShell: string, words: string[]): Promise<boolean> {
  if (words.length === 0) {
    return true;
  }
  const script = "process.stdout.write(JSON.stringify(process.argv.slice(1)))";
  const command = `exec${quotedWords([process.execPath.replace(/\\/g, "/"), "-e", script, "--", ...words])}`;
  try {
    const { stdout } = await promisify(execFile)(loginShell, ["-c", command], { windowsHide: true, timeout: SHELL_CHECK_TIMEOUT_MS });
    return stdout === JSON.stringify(words);
  } catch {
    return false;
  }
}
