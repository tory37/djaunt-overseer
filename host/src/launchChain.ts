import { execFile } from "child_process";
import * as path from "path";
import { promisify } from "util";

const PROCESS_TABLE_TIMEOUT_MS = 10_000;
const MAX_SWEEPS = 5;
const LAUNCH_SHELL_NAMES = ["bash.exe", "sh.exe"];
const PROCESS_TABLE_SCRIPT =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, " +
  "$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }), $_.Name }";

export interface ProcessRow {
  pid: number;
  parentPid: number;
  createdAtMs: number;
  name: string;
}

// Windows gives a pid to a new process once its owner has ended, so a pid names a program only together with its lifetime.
export interface EndedProgram {
  pid: number;
  startedAtMs: number;
  endedAtMs: number;
}

// Follows only the shells and the CLI they start. What the CLI itself started, such as an editor, is never listed.
export function launchChainPids(processes: ProcessRow[], ended: EndedProgram, cliName: string | undefined): number[] {
  const processesByPid = new Map(processes.map((row) => [row.pid, row]));
  const isChildOf = (child: ProcessRow, parentPid: number): boolean => {
    const runningParent = processesByPid.get(parentPid);
    const isPidReused = runningParent !== undefined && runningParent.createdAtMs > child.createdAtMs;
    return child.parentPid === parentPid && child.pid !== parentPid && !isPidReused;
  };
  const reusedRoot = processesByPid.get(ended.pid);
  const chain = processes.filter(
    ({ parentPid, createdAtMs }) =>
      parentPid === ended.pid &&
      createdAtMs >= ended.startedAtMs &&
      createdAtMs <= ended.endedAtMs &&
      (reusedRoot === undefined || createdAtMs < reusedRoot.createdAtMs),
  );
  for (const member of chain) {
    const isShell = LAUNCH_SHELL_NAMES.includes(member.name.toLowerCase());
    const isCliPart = (child: ProcessRow): boolean => cliName !== undefined && child.name.toLowerCase() === `${cliName}.exe`;
    chain.push(...processes.filter((child) => isChildOf(child, member.pid) && !chain.includes(child) && (isShell || isCliPart(child))));
  }
  return chain.map(({ pid }) => pid);
}

async function readProcesses(): Promise<ProcessRow[]> {
  const powershellPath = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-Command", PROCESS_TABLE_SCRIPT];
  const { stdout } = await promisify(execFile)(powershellPath, args, { windowsHide: true, timeout: PROCESS_TABLE_TIMEOUT_MS });
  return stdout.split(/\r?\n/).flatMap((line) => {
    const match = /^(\d+) (\d+) (\d+) (.+)$/.exec(line.trim());
    return match === null ? [] : [{ pid: Number(match[1]), parentPid: Number(match[2]), createdAtMs: Number(match[3]), name: match[4] }];
  });
}

// A shell or CLI that was still starting misses the console's close, and would run on after its session was reported ended.
export async function endLaunchChain(ended: EndedProgram, cliName: string | undefined): Promise<void> {
  if (process.platform !== "win32") {
    return;
  }
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    const pids = launchChainPids(await readProcesses(), ended, cliName);
    if (pids.length === 0) {
      return;
    }
    for (const pid of pids) {
      try {
        process.kill(pid);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          throw error;
        }
      }
    }
  }
  throw new Error(`Programs of the session with pid ${ended.pid} are still running`);
}
