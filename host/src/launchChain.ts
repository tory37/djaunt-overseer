import { execFile } from "child_process";
import * as path from "path";
import { promisify } from "util";

const SCRIPT_TIMEOUT_MS = 10_000;
const MAX_SWEEPS = 5;
const PROGRAMS_ENV_VAR = "OVERSEER_PROGRAMS";
const LAUNCH_SHELL_NAMES = ["bash.exe", "sh.exe"];
const PROCESS_TABLE_SCRIPT =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, " +
  "$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }), $_.Name }";

// An open handle keeps Windows from giving the pid to another program between the check and the end.
const END_SCRIPT = `
$programs = ConvertFrom-Json $env:${PROGRAMS_ENV_VAR}
foreach ($program in $programs) {
  try {
    $process = [Diagnostics.Process]::GetProcessById($program.pid)
    $handle = $process.Handle
    if (([DateTimeOffset]$process.StartTime).ToUnixTimeMilliseconds() -eq $program.createdAtMs) { $process.Kill() }
  } catch { }
}
exit 0`;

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
export function launchChainOf(processes: ProcessRow[], ended: EndedProgram, cliName: string | undefined): ProcessRow[] {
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
  return chain;
}

async function runPowershell(script: string, environment: NodeJS.ProcessEnv = {}): Promise<string> {
  const powershellPath = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const options = { windowsHide: true, timeout: SCRIPT_TIMEOUT_MS, env: { ...process.env, ...environment } };
  return (await promisify(execFile)(powershellPath, ["-NoProfile", "-NonInteractive", "-Command", script], options)).stdout;
}

export async function readProcesses(): Promise<ProcessRow[]> {
  return (await runPowershell(PROCESS_TABLE_SCRIPT)).split(/\r?\n/).flatMap((line) => {
    const match = /^(\d+) (\d+) (\d+) (.+)$/.exec(line.trim());
    return match === null ? [] : [{ pid: Number(match[1]), parentPid: Number(match[2]), createdAtMs: Number(match[3]), name: match[4] }];
  });
}

// Leaves a program that ended meanwhile, and whatever has its pid now.
export async function endPrograms(programs: Pick<ProcessRow, "pid" | "createdAtMs">[]): Promise<void> {
  const request = programs.map(({ pid, createdAtMs }) => ({ pid, createdAtMs }));
  await runPowershell(END_SCRIPT, { [PROGRAMS_ENV_VAR]: JSON.stringify(request) });
}

// A shell or CLI that was still starting misses the console's close, and would run on after its session was reported ended.
export async function endLaunchChain(ended: EndedProgram, cliName: string | undefined): Promise<void> {
  if (process.platform !== "win32") {
    return;
  }
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    const programs = launchChainOf(await readProcesses(), ended, cliName);
    if (programs.length === 0) {
      return;
    }
    await endPrograms(programs);
  }
  throw new Error(`Programs of the session with pid ${ended.pid} are still running`);
}
