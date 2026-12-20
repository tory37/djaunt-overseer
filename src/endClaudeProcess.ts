import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { isProcessAlive } from "./processTable";

const END_TIMEOUT_MS = 20_000;
const FORCED_EXIT_WAIT_MS = 5_000;
// Windows writes a start time as a FILETIME: 100 ns ticks since 1601.
const FILETIME_PATTERN = /^\d{1,20}$/;

// gone: that Claude no longer runs, so nothing was ended. unproven: the process could be another program, so it was left alone.
export type EndResult = "ended" | "gone" | "unproven" | "failed";

// Reading Handle opens the process. While it is open, Windows can't give the pid to another process between the check and the end.
function endScript(pid: number, processStart: string): string {
  return `
$ErrorActionPreference = 'Stop'
try { $process = [Diagnostics.Process]::GetProcessById(${pid}) } catch { 'gone'; exit }
try {
  $null = $process.Handle
  if ($process.HasExited -or $process.StartTime.ToFileTimeUtc() -ne ${processStart}) { 'gone'; exit }
  $process.Kill()
  if ($process.WaitForExit(${FORCED_EXIT_WAIT_MS})) { 'ended' } else { 'failed' }
} catch { if ($process.HasExited) { 'gone' } else { 'failed' } }`;
}

function endOnWindows(pid: number, processStart: string): Promise<EndResult> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", endScript(pid, processStart)],
      { timeout: END_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        const answer = String(stdout).trim();
        resolve(!error && (answer === "ended" || answer === "gone") ? answer : "failed");
      },
    );
  });
}

// Claude writes its own start time beside its session id, and removes the file when it exits.
function processStartOf(claudeHome: string, pid: number, sessionId: string): string | undefined {
  try {
    // A crash can leave the file padded with NULs.
    const fileText = fs.readFileSync(path.join(claudeHome, "sessions", `${pid}.json`), "utf8").replace(/\0+$/, "");
    const liveFile = JSON.parse(fileText) as { sessionId?: unknown; procStart?: unknown } | null;
    return liveFile?.sessionId === sessionId ? String(liveFile.procStart ?? "") : undefined;
  } catch {
    return undefined;
  }
}

// A pid alone can belong to another program by now: Windows soon gives the pid of an ended process to a new one.
export async function endClaudeProcess(claudeHome: string, pid: number, sessionId: string): Promise<EndResult> {
  if (!isProcessAlive(pid)) {
    return "gone";
  }
  const processStart = processStartOf(claudeHome, pid, sessionId);
  if (processStart === undefined) {
    return "unproven";
  }
  if (process.platform === "win32") {
    return FILETIME_PATTERN.test(processStart) ? endOnWindows(pid, processStart) : "unproven";
  }
  try {
    process.kill(pid, "SIGTERM");
    return "ended";
  } catch {
    return isProcessAlive(pid) ? "failed" : "gone";
  }
}
