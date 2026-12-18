import * as fs from "fs";
import * as path from "path";
import { SidebarSnapshot } from "./protocol";

export const HOST_SCRIPT_NAME = "cli.js";
export const BUILD_FILE_NAME = "build.json";
const LOG_FILE_NAME = "host.log";
const SNAPSHOT_FILE_NAME = "sidebar.json";
const OWNER_ONLY_FILE_MODE = 0o600;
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

export function snapshotPath(directory: string): string {
  return path.join(directory, SNAPSHOT_FILE_NAME);
}

export function writeSnapshot(directory: string, snapshot: SidebarSnapshot): void {
  const unfinishedPath = `${snapshotPath(directory)}.tmp`;
  fs.writeFileSync(unfinishedPath, JSON.stringify(snapshot), { mode: OWNER_ONLY_FILE_MODE });
  fs.renameSync(unfinishedPath, snapshotPath(directory));
}

export function readHostBuild(buildDir: string): HostBuild | undefined {
  try {
    const build = JSON.parse(fs.readFileSync(path.join(buildDir, BUILD_FILE_NAME), "utf8")) as Partial<HostBuild> | null;
    return typeof build?.contentHash === "string" && typeof build.builtAtMs === "number" ? (build as HostBuild) : undefined;
  } catch {
    return undefined;
  }
}