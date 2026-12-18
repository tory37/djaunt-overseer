import { execFileSync } from "child_process";

interface ProcessRow {
  ProcessId: number;
  ParentProcessId: number;
  Name: string;
}

const LIST_PROCESSES = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress";

export function descendantNames(rootPid: number): string[] {
  const output = execFileSync("powershell.exe", ["-NoProfile", "-Command", LIST_PROCESSES], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const rows = JSON.parse(output) as ProcessRow[];
  const namesUnder = (pid: number): string[] =>
    rows.filter((row) => row.ParentProcessId === pid).flatMap((row) => [row.Name.toLowerCase(), ...namesUnder(row.ProcessId)]);
  return namesUnder(rootPid);
}