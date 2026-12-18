import { execFile } from "child_process";
import { launchShellPidsOf, parseProcessTable, ProcessEntry } from "./processAncestry";

const PROCESS_TABLE_TIMEOUT_MS = 10_000;
export const RETRY_COOLDOWN_MS = 30_000;
const PROCESS_TABLE_SCRIPT =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, " +
  "$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }), $_.Name }";

export type ProcessTableReader = () => Promise<Map<number, ProcessEntry>>;

// On Windows the terminal runs Git Bash, which runs Claude as a child process instead of exec'ing it.
// A live process's parents don't change, so each Claude pid's launch shells are read once and kept while the process lives.
export class ClaudeAncestry {
  private readonly launchShellPidsByClaudePid = new Map<number, number[]>();
  private readonly retryAtMsByClaudePid = new Map<number, number>();
  private pendingRead: Promise<Map<number, ProcessEntry>> | undefined;

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly readTable: ProcessTableReader = readWindowsProcessTable,
    private readonly nowMs: () => number = Date.now,
    private readonly isPidAlive: (pid: number) => boolean = isProcessAlive,
  ) {}

  async ancestorsOf(claudePids: number[]): Promise<Map<number, number[]>> {
    if (this.platform !== "win32") {
      return new Map();
    }
    const livePids = new Set(claudePids);
    for (const cachedMap of [this.launchShellPidsByClaudePid, this.retryAtMsByClaudePid]) {
      for (const cachedPid of [...cachedMap.keys()]) {
        if (!livePids.has(cachedPid) && !this.isPidAlive(cachedPid)) {
          cachedMap.delete(cachedPid);
        }
      }
    }
    const unseenPids = claudePids.filter((pid) => !this.launchShellPidsByClaudePid.has(pid) && !this.isCoolingDown(pid));
    if (unseenPids.length > 0) {
      const processesByPid = await this.readProcessTable();
      for (const pid of unseenPids) {
        if (processesByPid.has(pid)) {
          this.launchShellPidsByClaudePid.set(pid, launchShellPidsOf(processesByPid, pid));
        } else {
          this.retryAtMsByClaudePid.set(pid, this.nowMs() + RETRY_COOLDOWN_MS);
        }
      }
    }
    return new Map(claudePids.flatMap((pid) => {
      const launchShellPids = this.launchShellPidsByClaudePid.get(pid);
      return launchShellPids === undefined ? [] : [[pid, launchShellPids] as const];
    }));
  }

  private isCoolingDown(pid: number): boolean {
    const retryAtMs = this.retryAtMsByClaudePid.get(pid);
    return retryAtMs !== undefined && this.nowMs() < retryAtMs;
  }

  private readProcessTable(): Promise<Map<number, ProcessEntry>> {
    this.pendingRead ??= this.readTable().finally(() => {
      this.pendingRead = undefined;
    });
    return this.pendingRead;
  }
}

// Signal 0 only checks the process exists; EPERM means it exists but belongs to someone else.
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readWindowsProcessCreatedAtMs(pid: number): Promise<number | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return Promise.resolve(undefined);
  }
  const creationScript =
    `$process = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; ` +
    "if ($process -and $process.CreationDate) { ([DateTimeOffset]$process.CreationDate).ToUnixTimeMilliseconds() }";
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", creationScript],
      { timeout: PROCESS_TABLE_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        const createdAtMs = Number(String(stdout).trim());
        resolve(error || String(stdout).trim() === "" || Number.isNaN(createdAtMs) ? undefined : createdAtMs);
      },
    );
  });
}

function readWindowsProcessTable(): Promise<Map<number, ProcessEntry>> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PROCESS_TABLE_SCRIPT],
      { timeout: PROCESS_TABLE_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => resolve(error ? new Map() : parseProcessTable(String(stdout))),
    );
  });
}
