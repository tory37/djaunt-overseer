import { execFile } from "child_process";
import { ancestorPidsOf, parseProcessTable } from "./processAncestry";

const PROCESS_TABLE_TIMEOUT_MS = 10_000;
const PROCESS_TABLE_SCRIPT = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.ParentProcessId }";

// On Windows the terminal runs Git Bash, which runs Claude as a child process instead of exec'ing it.
// A live process's parents don't change, so each Claude pid's ancestors are read once and kept while it lives.
export class ClaudeAncestry {
  private readonly ancestorPidsByClaudePid = new Map<number, number[]>();
  private pendingRead: Promise<Map<number, number>> | undefined;

  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  async ancestorsOf(claudePids: number[]): Promise<Map<number, number[]>> {
    if (this.platform !== "win32") {
      return new Map();
    }
    const livePids = new Set(claudePids);
    for (const cachedPid of [...this.ancestorPidsByClaudePid.keys()]) {
      if (!livePids.has(cachedPid)) {
        this.ancestorPidsByClaudePid.delete(cachedPid);
      }
    }
    const unseenPids = claudePids.filter((pid) => !this.ancestorPidsByClaudePid.has(pid));
    if (unseenPids.length > 0) {
      const parentPidByPid = await this.readProcessTable();
      for (const pid of unseenPids) {
        if (parentPidByPid.has(pid)) {
          this.ancestorPidsByClaudePid.set(pid, ancestorPidsOf(parentPidByPid, pid));
        }
      }
    }
    return new Map(claudePids.flatMap((pid) => {
      const ancestorPids = this.ancestorPidsByClaudePid.get(pid);
      return ancestorPids === undefined ? [] : [[pid, ancestorPids] as const];
    }));
  }

  private readProcessTable(): Promise<Map<number, number>> {
    this.pendingRead ??= readWindowsProcessTable().finally(() => {
      this.pendingRead = undefined;
    });
    return this.pendingRead;
  }
}

function readWindowsProcessTable(): Promise<Map<number, number>> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PROCESS_TABLE_SCRIPT],
      { timeout: PROCESS_TABLE_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => resolve(error ? new Map() : parseProcessTable(String(stdout))),
    );
  });
}
