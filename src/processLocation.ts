import { execFile } from "child_process";
import { quoteForShell } from "./claudeLaunch";
import { MAX_ANCESTOR_DEPTH } from "./processAncestry";

const LOCATE_TIMEOUT_MS = 5_000;
const TMUX_PANE_FORMAT = "#{pane_pid} #{pane_id} #{session_id}";
const TMUX_PANE_ID_PATTERN = /^%\d+$/;
const TMUX_SESSION_ID_PATTERN = /^\$\d+$/;
// macOS ps prints "??" for a process with no tty; Linux prints "?".
const NO_TTY_VALUES = ["??", "?"];

export interface TmuxPane {
  panePid: number;
  paneId: string;
  sessionId: string;
}

// Parses lines of "<pid> <parent pid>"; lines that don't parse are skipped.
export function parseParentPids(processListText: string): Map<number, number> {
  const parentPidByPid = new Map<number, number>();
  for (const line of processListText.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match !== null) {
      parentPidByPid.set(Number(match[1]), Number(match[2]));
    }
  }
  return parentPidByPid;
}

export function pidChainOf(parentPidByPid: Map<number, number>, pid: number, maxDepth = MAX_ANCESTOR_DEPTH): number[] {
  const pidChain = [pid];
  let parentPid = parentPidByPid.get(pid);
  while (parentPid !== undefined && pidChain.length <= maxDepth) {
    if (!parentPidByPid.has(parentPid) || pidChain.includes(parentPid)) {
      break;
    }
    pidChain.push(parentPid);
    parentPid = parentPidByPid.get(parentPid);
  }
  return pidChain;
}

// Ids are kept only in tmux's own "%N" and "$N" forms, so they are safe to put in a shell command.
export function parseTmuxPanes(listPanesText: string): TmuxPane[] {
  const panes: TmuxPane[] = [];
  for (const line of listPanesText.split(/\r?\n/)) {
    const [panePidText, paneId, sessionId] = line.trim().split(" ");
    const isValidPane = /^\d+$/.test(panePidText ?? "") && TMUX_PANE_ID_PATTERN.test(paneId ?? "") && TMUX_SESSION_ID_PATTERN.test(sessionId ?? "");
    if (isValidPane) {
      panes.push({ panePid: Number(panePidText), paneId, sessionId });
    }
  }
  return panes;
}

export function paneRunningPid(panes: TmuxPane[], pidChain: number[]): TmuxPane | undefined {
  for (const pid of pidChain) {
    const pane = panes.find((candidate) => candidate.panePid === pid);
    if (pane !== undefined) {
      return pane;
    }
  }
  return undefined;
}

export function tmuxAttachCommand(pane: TmuxPane): string | undefined {
  if (!TMUX_PANE_ID_PATTERN.test(pane.paneId) || !TMUX_SESSION_ID_PATTERN.test(pane.sessionId)) {
    return undefined;
  }
  const sessionTarget = quoteForShell(pane.sessionId);
  const paneTarget = quoteForShell(pane.paneId);
  // tmux refuses to attach inside another tmux client, and VS Code may have inherited $TMUX.
  return `env -u TMUX tmux attach-session -t ${sessionTarget} ';' select-window -t ${paneTarget} ';' select-pane -t ${paneTarget}`;
}

export async function readPidChain(pid: number): Promise<number[]> {
  const processListText = await readCommandOutput("ps", ["-A", "-o", "pid=,ppid="]);
  return processListText === undefined ? [pid] : pidChainOf(parseParentPids(processListText), pid);
}

export async function readTmuxPanes(): Promise<TmuxPane[]> {
  // The attach drops $TMUX, so the panes must come from the same default server.
  const { TMUX: _inheritedTmux, ...envWithoutTmux } = process.env;
  const listPanesText = await readCommandOutput("tmux", ["list-panes", "-a", "-F", TMUX_PANE_FORMAT], envWithoutTmux);
  return listPanesText === undefined ? [] : parseTmuxPanes(listPanesText);
}

export function parseTty(psTtyText: string): string | undefined {
  const tty = psTtyText.trim();
  return tty === "" || NO_TTY_VALUES.includes(tty) ? undefined : tty;
}

export async function readTty(pid: number): Promise<string | undefined> {
  const psTtyText = await readCommandOutput("ps", ["-o", "tty=", "-p", String(pid)]);
  return psTtyText === undefined ? undefined : parseTty(psTtyText);
}

function readCommandOutput(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: LOCATE_TIMEOUT_MS, env }, (error, stdout) => resolve(error ? undefined : String(stdout)));
  });
}
