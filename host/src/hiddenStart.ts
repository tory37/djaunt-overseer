import { spawn } from "child_process";
import * as os from "os";
import * as path from "path";
import { HOST_SCRIPT_NAME, hostLockPath, startScriptPath } from "./hostFiles";

const HIDDEN_WINDOW_STYLE = 0;
const APPEND_MODE = 8;
const ONLY_IF_STOPPED = "only-if-stopped";
// Turning off deletes the start script, so a host that was still starting then finds it gone and stops.
export const ONLY_WHILE_ON = "only-while-on";
const PARENT_APP_ENV_VAR = /^(VSCODE_|ELECTRON_|NODE_OPTIONS$)/i;

// JScript reads a script file in the system codepage, so every other character is escaped.
function asciiStringLiteral(text: string): string {
  return JSON.stringify(text).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// node.exe is a console program, so Windows opens a window for it unless Windows Script Host starts it hidden.
export function startScriptText(nodePath: string, buildDir: string, directory: string): string {
  const command = `"${nodePath}" "${path.join(buildDir, HOST_SCRIPT_NAME)}" serve "${directory}" ${ONLY_WHILE_ON}`;
  return [
    "var isStopped = true;",
    `if (WScript.Arguments.length > 0 && WScript.Arguments(0) === "${ONLY_IF_STOPPED}") {`,
    "  try {",
    "    // A running host keeps this file locked, and Windows frees it after a crash.",
    `    new ActiveXObject("Scripting.FileSystemObject").OpenTextFile(${asciiStringLiteral(hostLockPath(directory))}, ${APPEND_MODE}, true).Close();`,
    "  } catch (error) {",
    "    isStopped = false;",
    "  }",
    "}",
    "if (isStopped) {",
    `  new ActiveXObject("WScript.Shell").Run(${asciiStringLiteral(command)}, ${HIDDEN_WINDOW_STYLE}, false);`,
    "}",
    "",
  ].join("\r\n");
}

// The engine is named because the user may have given .js files to another program.
function startScriptCommand(directory: string): { file: string; args: string[] } {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  return {
    file: path.join(systemRoot, "System32", "wscript.exe"),
    args: ["//B", "//Nologo", "//E:JScript", startScriptPath(directory)],
  };
}

// Runs every minute, so it looks for a running host without starting Node.
export function startIfStoppedCommand(directory: string): { file: string; args: string } {
  const { file, args } = startScriptCommand(directory);
  const scriptPath = args.pop();
  return { file, args: `${args.join(" ")} "${scriptPath}" ${ONLY_IF_STOPPED}` };
}

export function withoutParentAppEnv(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !PARENT_APP_ENV_VAR.test(name)));
}

export function startHostHidden(directory: string): Promise<void> {
  const { file, args } = startScriptCommand(directory);
  return new Promise((resolve, reject) => {
    const starter = spawn(file, args, {
      cwd: os.homedir(),
      env: withoutParentAppEnv(process.env),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    starter.on("error", reject);
    starter.on("exit", (exitCode) =>
      exitCode === 0 ? resolve() : reject(new Error(`Windows Script Host could not start the host (exit code ${exitCode})`)),
    );
  });
}