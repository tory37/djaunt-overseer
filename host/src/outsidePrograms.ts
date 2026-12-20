import { execFile } from "child_process";
import * as path from "path";
import { promisify } from "util";
import { parseObject } from "./protocol";

const REQUEST_ENV_VAR = "OVERSEER_OUTSIDE_PROGRAM";
const NATIVE_CODE_ENV_VAR = "OVERSEER_NATIVE_CODE";
const SCRIPT_TIMEOUT_MS = 45_000;
const NOTICE =
  "[Overseer] Your phone took this session over, so it ended here. Open it again from the Overseer sidebar in VS Code, not in this terminal.";

// The live file's process: a later process with the same pid has another start.
export interface ProgramIdentity {
  pid: number;
  processStart: string;
  sessionId: string;
  liveFile: string;
}

export interface ProgramFacts {
  programPath: string;
  commandLine: string[];
  // The program and what started it, nearest first.
  launchPids: number[];
}

export type ProgramRefusal = "gone" | "denied" | "otherProcess" | "otherChat" | "notIdle" | "stillRunning";

export type InspectOutcome = { kind: "facts"; facts: ProgramFacts } | { kind: "refused"; reason: ProgramRefusal };
// Forced: it did not exit when asked, so it could not clean up.
export type EndOutcome = { kind: "ended"; isForced: boolean } | { kind: "refused"; reason: ProgramRefusal };

export interface OutsidePrograms {
  inspect(identity: ProgramIdentity): Promise<InspectOutcome>;
  end(identity: ProgramIdentity, options: { mustBeIdle: boolean }): Promise<EndOutcome>;
}

// An open handle keeps Windows from giving the pid to another process between the check and the end.
// Ctrl+C clears a draft, stops a turn and then exits. It never submits a prompt or allows anything, as an Enter could.
const NATIVE_CODE = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class OutsideProgram {
  const uint QUERY_LIMITED = 0x1000, TERMINATE = 0x1, SYNCHRONIZE = 0x100000;
  const uint READ_WRITE = 0xC0000000, SHARE_READ_WRITE = 3, OPEN_EXISTING = 3;
  const uint ENABLE_PROCESSED_INPUT = 1, ENABLE_PROCESSED_OUTPUT = 1, ENABLE_VIRTUAL_TERMINAL = 4;
  const uint BETWEEN_PRESSES_MS = 400, CLEAN_EXIT_MS = 8000, FORCED_EXIT_MS = 5000;
  const int MAX_PRESSES = 6;
  static readonly IntPtr INVALID = new IntPtr(-1);

  [StructLayout(LayoutKind.Explicit, CharSet = CharSet.Unicode)]
  struct KeyRecord {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public int IsDown;
    [FieldOffset(8)] public ushort RepeatCount;
    [FieldOffset(10)] public ushort VirtualKey;
    [FieldOffset(12)] public ushort ScanCode;
    [FieldOffset(14)] public ushort Character;
    [FieldOffset(16)] public uint ControlKeys;
  }

  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref uint size);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint exitCode);
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr console, out uint mode);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr console, uint mode);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool WriteConsoleInput(IntPtr console, KeyRecord[] records, uint count, out uint written);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool WriteConsole(IntPtr console, string text, uint chars, out uint written, IntPtr reserved);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string commandLine, out int count);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);

  public static int LastError;

  public static IntPtr Open(uint pid) {
    IntPtr process = OpenProcess(QUERY_LIMITED | TERMINATE | SYNCHRONIZE, false, pid);
    LastError = Marshal.GetLastWin32Error();
    return process;
  }
  public static bool HasEnded(IntPtr process) { return WaitForSingleObject(process, 0) == 0; }
  public static string StartOf(IntPtr process) {
    long created, exited, kernel, user;
    return GetProcessTimes(process, out created, out exited, out kernel, out user) ? created.ToString() : "";
  }
  public static string PathOf(IntPtr process) {
    StringBuilder path = new StringBuilder(32768);
    uint size = (uint)path.Capacity;
    return QueryFullProcessImageName(process, 0, path, ref size) ? path.ToString() : "";
  }
  public static string[] WordsOf(string commandLine) {
    int count;
    IntPtr list = CommandLineToArgvW(commandLine, out count);
    string[] words = new string[count];
    for (int i = 0; i < count; i++) words[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(list, i * IntPtr.Size));
    LocalFree(list);
    return words;
  }

  static bool ReadsRawKeys(IntPtr keys) {
    uint mode;
    return keys != INVALID && GetConsoleMode(keys, out mode) && (mode & ENABLE_PROCESSED_INPUT) == 0;
  }
  static void PressCtrlC(IntPtr keys) {
    KeyRecord down = new KeyRecord { EventType = 1, IsDown = 1, RepeatCount = 1, VirtualKey = 0x43, ScanCode = 0x2E, Character = 3, ControlKeys = 8 };
    KeyRecord up = down;
    up.IsDown = 0;
    uint written;
    WriteConsoleInput(keys, new[] { down, up }, 2, out written);
  }
  static void Print(IntPtr screen, string text) {
    uint mode, written;
    if (screen == INVALID || !GetConsoleMode(screen, out mode)) return;
    SetConsoleMode(screen, mode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL);
    WriteConsole(screen, text, (uint)text.Length, out written, IntPtr.Zero);
    SetConsoleMode(screen, mode);
  }

  public static string End(IntPtr process, uint pid, string notice) {
    FreeConsole();
    bool hasConsole = AttachConsole(pid);
    SetConsoleCtrlHandler(IntPtr.Zero, true);
    IntPtr keys = hasConsole ? CreateFile("CONIN$", READ_WRITE, SHARE_READ_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero) : INVALID;
    IntPtr screen = hasConsole ? CreateFile("CONOUT$", READ_WRITE, SHARE_READ_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero) : INVALID;
    int presses = 0;
    while (presses < MAX_PRESSES && !HasEnded(process) && ReadsRawKeys(keys)) {
      PressCtrlC(keys);
      presses++;
      WaitForSingleObject(process, BETWEEN_PRESSES_MS);
    }
    bool isForced = WaitForSingleObject(process, presses == 0 ? 0 : CLEAN_EXIT_MS) != 0;
    if (isForced) {
      TerminateProcess(process, 0);
      if (WaitForSingleObject(process, FORCED_EXIT_MS) != 0) return "stillRunning";
    }
    string escape = ((char)27).ToString();
    string reset = escape + "[0m";
    foreach (string mode in new[] { "1000l", "1002l", "1003l", "1004l", "1006l", "1049l", "2004l", "25h" }) reset += escape + "[?" + mode;
    Print(screen, (isForced ? reset : "") + "\\r\\n" + notice + "\\r\\n");
    return isForced ? "forced" : "asked";
  }
}`;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Send-Answer($answer) {
  $json = ConvertTo-Json -InputObject $answer -Compress -Depth 4
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
  [Console]::Out.Flush()
  exit 0
}
$request = ConvertFrom-Json $env:${REQUEST_ENV_VAR}
Add-Type -TypeDefinition $env:${NATIVE_CODE_ENV_VAR}
$process = [OutsideProgram]::Open($request.pid)
if ($process -eq [IntPtr]::Zero) {
  if ([OutsideProgram]::LastError -eq 87) { Send-Answer @{ refused = 'gone' } } else { Send-Answer @{ refused = 'denied' } }
}
if ([OutsideProgram]::HasEnded($process)) { Send-Answer @{ refused = 'gone' } }
if ([OutsideProgram]::StartOf($process) -cne $request.processStart) { Send-Answer @{ refused = 'otherProcess' } }
if ($request.action -eq 'inspect') {
  $rows = @{}
  Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate | ForEach-Object { $rows[[int]$_.ProcessId] = $_ }
  $launchPids = @([int]$request.pid)
  $child = $rows[[int]$request.pid]
  while ($child -and $launchPids.Count -lt 8) {
    $parent = $rows[[int]$child.ParentProcessId]
    if (-not $parent -or $parent.CreationDate -gt $child.CreationDate -or $launchPids -contains [int]$parent.ProcessId) { break }
    $launchPids += [int]$parent.ProcessId
    $child = $parent
  }
  $commandLine = (Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$request.pid)").CommandLine
  if (-not $commandLine) { Send-Answer @{ refused = 'denied' } }
  Send-Answer @{ programPath = [OutsideProgram]::PathOf($process); commandLine = @([OutsideProgram]::WordsOf($commandLine)); launchPids = @($launchPids) }
}
$live = $null
foreach ($try in 1..5) {
  try { $live = ConvertFrom-Json ([IO.File]::ReadAllText($request.liveFile).TrimEnd([char]0)); break } catch { Start-Sleep -Milliseconds 50 }
}
$isSameChat = $live -and $live.sessionId -ceq $request.sessionId -and [string]$live.procStart -ceq $request.processStart -and $live.pid -eq $request.pid
if (-not $isSameChat) { Send-Answer @{ refused = 'otherChat' } }
if ($request.mustBeIdle -and $live.status -cne 'idle') { Send-Answer @{ refused = 'notIdle' } }
$end = [OutsideProgram]::End($process, $request.pid, $request.notice)
if ($end -eq 'stillRunning') { Send-Answer @{ refused = 'stillRunning' } }
Send-Answer @{ isForced = ($end -eq 'forced') }
`;

async function runScript(request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const powershellPath = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await promisify(execFile)(powershellPath, ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], {
    windowsHide: true,
    timeout: SCRIPT_TIMEOUT_MS,
    env: { ...process.env, [REQUEST_ENV_VAR]: JSON.stringify(request), [NATIVE_CODE_ENV_VAR]: NATIVE_CODE },
  });
  const answer = parseObject(Buffer.from(stdout, "base64").toString("utf8"));
  if (answer === undefined) {
    throw new Error("The program check gave no answer");
  }
  return answer;
}

export const windowsPrograms: OutsidePrograms = {
  async inspect(identity) {
    const { refused, ...facts } = await runScript({ action: "inspect", ...identity });
    return refused === undefined
      ? { kind: "facts", facts: facts as unknown as ProgramFacts }
      : { kind: "refused", reason: refused as ProgramRefusal };
  },

  async end(identity, { mustBeIdle }) {
    const { refused, isForced } = await runScript({ action: "end", mustBeIdle, notice: NOTICE, ...identity });
    return refused === undefined ? { kind: "ended", isForced: isForced === true } : { kind: "refused", reason: refused as ProgramRefusal };
  },
};
