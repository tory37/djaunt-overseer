import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { AGY_BINARY_NAME } from "./aiChoice";
import { agyWindowsInstallPath, newAgySessionCommand } from "./agyLaunch";
import { executableNames, loginShellLookupCommand, resolveLoginShell } from "./loginShell";

const COMMAND_TIMEOUT_MS = 10_000;

export function resolveClaudeBinary(): Promise<string> {
  return resolveCliBinary("claude");
}

// VS Code's own PATH can miss version-manager installs like nvm, so ask the user's login shell.
export async function resolveCliBinary(binaryName: string): Promise<string> {
  const pathMatch = await findOnPath(binaryName);
  if (pathMatch !== undefined) {
    // Windows cannot run a bare "claude" without its extension, so it gets the full path.
    return process.platform === "win32" ? pathMatch : binaryName;
  }
  const userShell = resolveLoginShell(process.platform, process.env, fs.existsSync);
  if (userShell === undefined) {
    throw new Error(`${binaryName} not found on PATH, and Git Bash is not installed to look further`);
  }
  const resolvedPath = (await execFileText(userShell, ["-l", "-i", "-c", loginShellLookupCommand(binaryName, process.platform)]))
    .trim()
    .split(/\r?\n/)
    .pop();
  if (!resolvedPath) {
    throw new Error(`${binaryName} not found on PATH or in the login shell`);
  }
  return resolvedPath;
}

async function findOnPath(binaryName: string): Promise<string | undefined> {
  const pathDirectories = (process.env.PATH ?? "").split(path.delimiter).filter((directory) => directory !== "");
  const fileNames = executableNames(binaryName, process.platform, process.env);
  for (const directory of pathDirectories) {
    for (const fileName of fileNames) {
      const candidate = path.join(directory, fileName);
      const isExecutable = await fs.promises
        .access(candidate, fs.constants.X_OK)
        .then(() => true)
        .catch(() => false);
      if (isExecutable) {
        return candidate;
      }
    }
  }
  return undefined;
}

// Undefined when agy is neither on PATH nor at its Windows install path.
export async function resolveAgyCommand(): Promise<string | undefined> {
  const isOnPath = await resolveCliBinary(AGY_BINARY_NAME).then(() => true, () => false);
  if (isOnPath) {
    return newAgySessionCommand(undefined);
  }
  const installPath = agyWindowsInstallPath(process.platform, process.env);
  return installPath !== undefined && fs.existsSync(installPath) ? newAgySessionCommand(installPath) : undefined;
}

// For running agy itself, without a shell. The install path comes first, because asking the login shell is slow.
export async function resolveAgyBinary(): Promise<string | undefined> {
  const installPath = agyWindowsInstallPath(process.platform, process.env);
  if (installPath !== undefined && fs.existsSync(installPath)) {
    return installPath;
  }
  return resolveCliBinary(AGY_BINARY_NAME).catch(() => undefined);
}

export function execFileText(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });
}
