import * as fs from "fs";
import * as path from "path";
import { LIMITS_SCRIPT_NAME } from "../../src/claudeStatusLine";
import { isSnapshot, SidebarSnapshot } from "./protocol";

export const HOST_SCRIPT_NAME = "cli.js";
export const BUILD_FILE_NAME = "build.json";
const LOG_FILE_NAME = "host.log";
const SNAPSHOT_FILE_NAME = "sidebar.json";
const REMOVED_SESSIONS_FILE_NAME = "removed-sessions.json";
const GROUP_EDITS_FILE_NAME = "group-edits.json";
const PHONES_FILE_NAME = "phones.json";
const CLAUDE_SETTINGS_FILE_NAME = "claude-settings.json";
const CLAUDE_SETTINGS_WITH_LIMITS_FILE_NAME = "claude-settings-limits.json";
const OWN_STATUS_LINE_FILE_NAME = "claude-own-status-line.txt";
const APP_FOLDER_NAME = "app";
const UPLOADS_FOLDER_NAME = "uploads";
const OWNER_ONLY_FILE_MODE = 0o600;
const START_SCRIPT_NAME = "start-host.js";
const LOCK_FILE_NAME = "host.lock";
const OWNER_FILE_NAME = "turned-on-by.txt";

export interface HostBuild {
  contentHash: string;
  builtAtMs: number;
}

export function hostLogPath(directory: string): string {
  return path.join(directory, LOG_FILE_NAME);
}

export function hostLockPath(directory: string): string {
  return path.join(directory, LOCK_FILE_NAME);
}

export function startScriptPath(directory: string): string {
  return path.join(directory, START_SCRIPT_NAME);
}

export function ownerPath(directory: string): string {
  return path.join(directory, OWNER_FILE_NAME);
}

export function snapshotPath(directory: string): string {
  return path.join(directory, SNAPSHOT_FILE_NAME);
}

export function removedSessionsPath(directory: string): string {
  return path.join(directory, REMOVED_SESSIONS_FILE_NAME);
}

export function groupEditsPath(directory: string): string {
  return path.join(directory, GROUP_EDITS_FILE_NAME);
}

export function phonesPath(directory: string): string {
  return path.join(directory, PHONES_FILE_NAME);
}

export function claudeSettingsPath(directory: string): string {
  return path.join(directory, CLAUDE_SETTINGS_FILE_NAME);
}

export function claudeSettingsWithLimitsPath(directory: string): string {
  return path.join(directory, CLAUDE_SETTINGS_WITH_LIMITS_FILE_NAME);
}

export function limitsScriptPath(directory: string): string {
  return path.join(directory, LIMITS_SCRIPT_NAME);
}

export function ownStatusLinePath(directory: string): string {
  return path.join(directory, OWN_STATUS_LINE_FILE_NAME);
}

export function removeClaudeSettings(directory: string): void {
  const pathsOf = [claudeSettingsPath, claudeSettingsWithLimitsPath, limitsScriptPath, ownStatusLinePath];
  for (const filePath of pathsOf.map((pathOf) => pathOf(directory))) {
    fs.rmSync(filePath, { force: true });
  }
}

export function appFolderPath(directory: string): string {
  return path.join(directory, APP_FOLDER_NAME);
}

export function uploadsFolderPath(directory: string): string {
  return path.join(directory, UPLOADS_FOLDER_NAME);
}

// A reader never sees a half-written file.
export function writePrivateFile(filePath: string, text: string): void {
  const unfinishedPath = `${filePath}.tmp`;
  fs.writeFileSync(unfinishedPath, text, { mode: OWNER_ONLY_FILE_MODE });
  fs.renameSync(unfinishedPath, filePath);
}

export function writePrivateJson(filePath: string, content: unknown): void {
  writePrivateFile(filePath, JSON.stringify(content));
}

// Its states hold only while the VS Code window that sent it is open.
export interface PublishedSnapshot extends SidebarSnapshot {
  publisherPid: number;
}

export function readSnapshot(directory: string): PublishedSnapshot | undefined {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(snapshotPath(directory), "utf8"));
    return isSnapshot(saved) && typeof (saved as Partial<PublishedSnapshot>).publisherPid === "number" ? (saved as PublishedSnapshot) : undefined;
  } catch {
    return undefined;
  }
}

export function readHostBuild(buildDir: string): HostBuild | undefined {
  try {
    const build = JSON.parse(fs.readFileSync(path.join(buildDir, BUILD_FILE_NAME), "utf8")) as Partial<HostBuild> | null;
    return typeof build?.contentHash === "string" && typeof build.builtAtMs === "number" ? (build as HostBuild) : undefined;
  } catch {
    return undefined;
  }
}