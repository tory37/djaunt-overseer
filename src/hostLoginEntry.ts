import { execFile } from "child_process";
import { createHash } from "crypto";
import * as path from "path";
import { promisify } from "util";

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const MAX_RUN_COMMAND_CHARS = 260;

const LOGIN_ENTRY_NAME = "Overseer Mobile Host";

// A host in another folder, as in a test, gets its own entry, so it never replaces or removes the real one.
export function loginEntryNameFor(directory: string, usualDirectory: string): string {
  const folderHash = createHash("sha256").update(directory.toLowerCase()).digest("hex").slice(0, 8);
  return directory === usualDirectory ? LOGIN_ENTRY_NAME : `${LOGIN_ENTRY_NAME} ${folderHash}`;
}

function runReg(...args: string[]): Promise<unknown> {
  const regPath = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  return promisify(execFile)(regPath, args, { windowsHide: true });
}

export async function hasLoginEntry(entryName: string): Promise<boolean> {
  try {
    await runReg("query", RUN_KEY, "/v", entryName);
    return true;
  } catch {
    return false;
  }
}

export async function addLoginEntry(entryName: string, commandLine: string): Promise<void> {
  if (commandLine.length > MAX_RUN_COMMAND_CHARS) {
    throw new Error("The path to the host folder is too long for Windows to start the host at login.");
  }
  try {
    await runReg("add", RUN_KEY, "/v", entryName, "/t", "REG_SZ", "/d", commandLine, "/f");
  } catch (error) {
    throw new Error("Windows would not add the host's login entry.", { cause: error });
  }
}

export async function removeLoginEntry(entryName: string): Promise<void> {
  try {
    await runReg("delete", RUN_KEY, "/v", entryName, "/f");
  } catch (error) {
    if (await hasLoginEntry(entryName)) {
      throw new Error("Windows would not remove the host's login entry.", { cause: error });
    }
  }
}
