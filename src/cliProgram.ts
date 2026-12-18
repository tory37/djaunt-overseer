import { withoutParentAppEnv } from "../host/src/hiddenStart";
import { SessionLaunch } from "../host/src/protocol";
import { launchShellCommand } from "./claudeLaunch";

export const SESSION_ID_ENV_VAR = "OVERSEER_SESSION_ID";
export const CLI_ENV_VAR = "OVERSEER_CLI";
export const CODEX_LAUNCH_ID_PREFIX = "codex-launch-";
export const AGY_LAUNCH_ID_PREFIX = "agy-launch-";
const CLI_LAUNCH_ID_PREFIXES = [CODEX_LAUNCH_ID_PREFIX, AGY_LAUNCH_ID_PREFIX];
// The tab's own size replaces this as soon as it attaches.
const START_SIZE = { cols: 120, rows: 30 };

export function isCliLaunchId(sessionId: string): boolean {
  return CLI_LAUNCH_ID_PREFIXES.some((prefix) => sessionId.startsWith(prefix));
}

export function cliEnvOf(cliName: string | undefined): Record<string, string> {
  return cliName === undefined ? {} : { [CLI_ENV_VAR]: cliName };
}

export function loginShellArgs(cliCommand: string): string[] {
  return ["-l", "-i", "-c", launchShellCommand(cliCommand)];
}

// VS Code gives its terminals these names, and the CLIs pick their colors and keys by them.
export function hostedProgram(programFile: string, programArgs: string[], env: Record<string, string>): Pick<SessionLaunch, "file" | "args" | "env" | "cols" | "rows"> {
  const inheritedEnv = Object.entries(withoutParentAppEnv(process.env)).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return {
    file: programFile,
    args: programArgs,
    env: { ...Object.fromEntries(inheritedEnv), TERM_PROGRAM: "vscode", COLORTERM: "truecolor", ...env },
    ...START_SIZE,
  };
}
