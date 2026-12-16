import * as fs from "fs";
import * as vscode from "vscode";
import { launchShellCommand, newSessionCommand } from "./claudeLaunch";
import { displayTitle, SessionMeta } from "./indexer";
import { LiveSession } from "./liveParse";
import { GIT_BASH_MISSING_MESSAGE, resolveLoginShell } from "./loginShell";
import { sessionIdsByTerminalPid } from "./processAncestry";
import { ClaudeAncestry } from "./processTable";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUSPEND_TIMEOUT_MS = 8_000;
const CLEAR_INPUT_LINE = "\x15";
const SUBMIT_KEY = "\r";
const SUBMIT_DELAY_MS = 200;
const TERMINAL_ICON_COLOR_ID = "overseer.terminalIcon";
export const SESSION_ID_ENV_VAR = "OVERSEER_SESSION_ID";

// Terminals revived after a window reload can lose their env, so they are matched to sessions by pid instead.
// A terminal whose session changed under it is also here, and this entry wins over its stale env.
const adoptedTerminalSessionIds = new WeakMap<vscode.Terminal, string>();
const claudeAdoptedTerminals = new WeakSet<vscode.Terminal>();
const claudeAncestry = new ClaudeAncestry();

export function sessionIdOfTerminal(terminal: vscode.Terminal): string | undefined {
  const creationOptions = terminal.creationOptions as vscode.TerminalOptions;
  return adoptedTerminalSessionIds.get(terminal) ?? creationOptions.env?.[SESSION_ID_ENV_VAR] ?? undefined;
}

export function findSessionTerminal(sessionId: string): vscode.Terminal | undefined {
  return vscode.window.terminals.find((terminal) => sessionIdOfTerminal(terminal) === sessionId);
}

export async function liveSessionIdsByTerminalPid(liveSessions: Map<string, LiveSession>): Promise<Map<number, string>> {
  const claudeSessions = [...liveSessions.values()].filter(
    (liveSession): liveSession is LiveSession & { pid: number } => liveSession.pid !== undefined,
  );
  const ancestorPidsByClaudePid = await claudeAncestry.ancestorsOf(claudeSessions.map((liveSession) => liveSession.pid));
  return sessionIdsByTerminalPid(
    claudeSessions.map((liveSession) => ({
      sessionId: liveSession.sessionId,
      pid: liveSession.pid,
      ancestorPids: ancestorPidsByClaudePid.get(liveSession.pid) ?? [],
    })),
  );
}

// On macOS and Linux the terminal execs claude, so its process ID is Claude's pid; on Windows Claude runs a few processes below it.
// A plain shell has no Claude pid, so its pid is saved at launch and matched here.
export async function adoptTerminalsByPid(
  sessionIdsByClaudeTerminalPid: Map<number, string>,
  shellPidsBySessionId: Record<string, number | undefined>,
): Promise<boolean> {
  const sessionIdsByPid = new Map(sessionIdsByClaudeTerminalPid);
  for (const [sessionId, shellPid] of Object.entries(shellPidsBySessionId)) {
    if (shellPid !== undefined) {
      sessionIdsByPid.set(shellPid, sessionId);
    }
  }
  let adoptedAny = false;
  for (const terminal of vscode.window.terminals) {
    if (sessionIdOfTerminal(terminal) !== undefined) {
      continue;
    }
    const terminalPid = await terminal.processId;
    if (terminalPid === undefined) {
      continue;
    }
    const matchedSessionId = sessionIdsByPid.get(terminalPid);
    if (matchedSessionId !== undefined) {
      adoptedTerminalSessionIds.set(terminal, matchedSessionId);
      if (sessionIdsByClaudeTerminalPid.has(terminalPid)) {
        claudeAdoptedTerminals.add(terminal);
      }
      adoptedAny = true;
    }
  }
  return adoptedAny;
}

export interface SessionSwitch {
  fromSessionId: string;
  toSessionId: string;
}

// /clear and /resume start a new session in the same Claude process, so the terminal follows its pid to the new session.
// A plain shell is skipped: on Windows a claude typed into it is its child and would otherwise take over its row.
// A terminal adopted for a Claude that has since exited is let go, so resume never shows the shell it left behind.
export async function followSwitchedSessions(
  sessionIdsByClaudeTerminalPid: Map<number, string>,
  shellSessionIds: Set<string>,
): Promise<{ sessionSwitches: SessionSwitch[]; releasedAny: boolean }> {
  const sessionSwitches: SessionSwitch[] = [];
  let releasedAny = false;
  for (const terminal of vscode.window.terminals) {
    const fromSessionId = sessionIdOfTerminal(terminal);
    if (fromSessionId !== undefined && shellSessionIds.has(fromSessionId)) {
      continue;
    }
    const terminalPid = await terminal.processId;
    const toSessionId = terminalPid === undefined ? undefined : sessionIdsByClaudeTerminalPid.get(terminalPid);
    if (toSessionId === undefined && claudeAdoptedTerminals.has(terminal)) {
      adoptedTerminalSessionIds.delete(terminal);
      claudeAdoptedTerminals.delete(terminal);
      releasedAny = true;
      continue;
    }
    if (fromSessionId !== undefined && toSessionId !== undefined && toSessionId !== fromSessionId) {
      adoptedTerminalSessionIds.set(terminal, toSessionId);
      sessionSwitches.push({ fromSessionId, toSessionId });
    }
  }
  return { sessionSwitches, releasedAny };
}

export function resumeSession(
  meta: SessionMeta,
  log: vscode.OutputChannel,
  forkSessionId?: string,
): vscode.Terminal | undefined {
  if (!SESSION_ID_PATTERN.test(meta.sessionId)) {
    void vscode.window.showErrorMessage(`Overseer: "${meta.sessionId}" is not a session ID Claude can resume.`);
    return undefined;
  }
  if (meta.resumeCwd === undefined) {
    void vscode.window.showErrorMessage(
      `Overseer: can't tell which directory "${displayTitle(meta)}" belongs to. Its transcript is ${meta.transcriptFile}.`,
    );
    return undefined;
  }
  if (!fs.existsSync(meta.resumeCwd)) {
    void vscode.window.showErrorMessage(
      `Overseer: ${meta.resumeCwd} no longer exists (a removed worktree?), so Claude can't resume this session there.`,
    );
    return undefined;
  }

  if (forkSessionId !== undefined) {
    log.appendLine(`Forking ${meta.sessionId} as ${forkSessionId} in ${meta.resumeCwd}`);
    return launchClaudeTerminal(
      `${displayTitle(meta)} (fork)`,
      meta.resumeCwd,
      forkSessionId,
      `claude --resume ${meta.sessionId} --fork-session --session-id ${forkSessionId}`,
    );
  }

  const openTerminal = findSessionTerminal(meta.sessionId);
  if (openTerminal) {
    openTerminal.show();
    return openTerminal;
  }

  log.appendLine(`Resuming ${meta.sessionId} in ${meta.resumeCwd}`);
  return launchClaudeTerminal(displayTitle(meta), meta.resumeCwd, meta.sessionId, `claude --resume ${meta.sessionId}`);
}

export function startNewSession(
  sessionId: string,
  sessionName: string | undefined,
  cwd: string,
  log: vscode.OutputChannel,
  initialPrompt?: string,
  appendedSystemPrompt?: string,
): vscode.Terminal {
  log.appendLine(`Starting new session ${sessionId} in ${cwd}`);
  const claudeCommand = newSessionCommand(sessionId, sessionName, initialPrompt, appendedSystemPrompt);
  return launchClaudeTerminal(sessionName ?? "New session", cwd, sessionId, claudeCommand);
}

// Uses the user's default terminal profile, so it is the same shell as any other VS Code terminal.
export function openShellTerminal(sessionId: string, title: string, cwd: string, log: vscode.OutputChannel): vscode.Terminal | undefined {
  const openTerminal = findSessionTerminal(sessionId);
  if (openTerminal) {
    openTerminal.show();
    return openTerminal;
  }
  if (!fs.existsSync(cwd)) {
    void vscode.window.showErrorMessage(`Overseer: ${cwd} no longer exists, so the terminal can't open there.`);
    return undefined;
  }
  log.appendLine(`Opening terminal ${sessionId} in ${cwd}`);
  const terminal = vscode.window.createTerminal({
    name: title,
    cwd,
    env: { [SESSION_ID_ENV_VAR]: sessionId },
    location: vscode.TerminalLocation.Editor,
    iconPath: new vscode.ThemeIcon("terminal-bash"),
    color: new vscode.ThemeColor(TERMINAL_ICON_COLOR_ID),
  });
  terminal.show();
  return terminal;
}

export function attachBackgroundSession(
  meta: SessionMeta,
  agentId: string,
  log: vscode.OutputChannel,
): vscode.Terminal | undefined {
  if (!/^[0-9a-zA-Z-]+$/.test(agentId)) {
    void vscode.window.showErrorMessage(`Overseer: "${agentId}" is not an agent ID Claude can attach to.`);
    return undefined;
  }
  log.appendLine(`Attaching background agent ${agentId} (${meta.sessionId})`);
  const attachCwd = meta.resumeCwd !== undefined && fs.existsSync(meta.resumeCwd) ? meta.resumeCwd : meta.startCwd;
  return launchClaudeTerminal(displayTitle(meta), attachCwd, meta.sessionId, `claude attach ${agentId}`);
}

// Clears any half-typed draft first so the slash command isn't appended to it and sent as a prompt.
// Enter goes in its own write after a pause: Claude reads text and Enter in one chunk as a paste and drops the Enter.
export async function sendSlashCommand(terminal: vscode.Terminal, slashCommand: string): Promise<void> {
  terminal.sendText(CLEAR_INPUT_LINE, false);
  terminal.sendText(slashCommand, false);
  await new Promise((resolve) => setTimeout(resolve, SUBMIT_DELAY_MS));
  terminal.sendText(SUBMIT_KEY, false);
}

// /exit lets Claude shut down cleanly; if the tab is still open after the timeout, close it, which ends the process.
export async function suspendTerminal(terminal: vscode.Terminal): Promise<void> {
  let closeListener: vscode.Disposable | undefined;
  let timeoutHandle: NodeJS.Timeout | undefined;
  const terminalClosed = new Promise<void>((resolve) => {
    closeListener = vscode.window.onDidCloseTerminal((closedTerminal) => {
      if (closedTerminal === terminal) {
        resolve();
      }
    });
  });
  const timedOut = new Promise<"timeout">((resolve) => {
    timeoutHandle = setTimeout(() => resolve("timeout"), SUSPEND_TIMEOUT_MS);
  });
  await sendSlashCommand(terminal, "/exit");
  try {
    if ((await Promise.race([terminalClosed, timedOut])) === "timeout") {
      terminal.dispose();
    }
  } finally {
    closeListener?.dispose();
    clearTimeout(timeoutHandle);
  }
}

// Claude runs as the shell's own command, so /exit ends the process and VS Code closes the tab.
function launchClaudeTerminal(
  title: string,
  cwd: string,
  sessionId: string,
  claudeCommand: string,
): vscode.Terminal {
  const loginShell = resolveLoginShell(process.platform, process.env, fs.existsSync);
  if (loginShell === undefined) {
    void vscode.window.showErrorMessage(GIT_BASH_MISSING_MESSAGE);
    throw new Error(GIT_BASH_MISSING_MESSAGE);
  }
  const terminal = vscode.window.createTerminal({
    name: title,
    cwd,
    shellPath: loginShell,
    shellArgs: ["-l", "-i", "-c", launchShellCommand(claudeCommand)],
    env: { [SESSION_ID_ENV_VAR]: sessionId },
    location: vscode.TerminalLocation.Editor,
    iconPath: new vscode.ThemeIcon("terminal"),
    color: new vscode.ThemeColor(TERMINAL_ICON_COLOR_ID),
  });
  terminal.show();
  return terminal;
}
