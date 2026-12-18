import * as fs from "fs";
import * as path from "path";

export const HOST_SCRIPT_NAME = "cli.js";
export const BUILD_FILE_NAME = "build.json";
const LOG_FILE_NAME = "host.log";
const START_SCRIPT_NAME = "start-host.js";

export interface HostBuild {
  contentHash: string;
  builtAtMs: number;
}

export function hostLogPath(directory: string): string {
  return path.join(directory, LOG_FILE_NAME);
}

export function startScriptPath(directory: string): string {
  return path.join(directory, START_SCRIPT_NAME);
}

export function readHostBuild(buildDir: string): HostBuild | undefined {
  try {
    const build = JSON.parse(fs.readFileSync(path.join(buildDir, BUILD_FILE_NAME), "utf8")) as Partial<HostBuild> | null;
    return typeof build?.contentHash === "string" && typeof build.builtAtMs === "number" ? (build as HostBuild) : undefined;
  } catch {
    return undefined;
  }
}