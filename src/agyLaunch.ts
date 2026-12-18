import * as path from "path";
import { AGY_BINARY_NAME } from "./aiChoice";
import { quoteForShell } from "./claudeLaunch";
import { Environment } from "./loginShell";

// The Windows installer puts agy under %LOCALAPPDATA% and may not add it to the PATH VS Code sees.
export function agyWindowsInstallPath(platform: NodeJS.Platform, environment: Environment): string | undefined {
  if (platform !== "win32" || !environment.LOCALAPPDATA) {
    return undefined;
  }
  return path.win32.join(environment.LOCALAPPDATA, "agy", "bin", "agy.exe");
}

// Git Bash runs the launch, and it takes a Windows path only with forward slashes.
export function newAgySessionCommand(agyInstallPath: string | undefined): string {
  return agyInstallPath === undefined ? AGY_BINARY_NAME : quoteForShell(agyInstallPath.replace(/\\/g, "/"));
}
