import * as fs from "fs";
import * as vscode from "vscode";
import { launchShellCommand, newSessionCommand } from "./claudeLaunch";
import { randomUUID } from "crypto";
import { AGY_BINARY_NAME } from "./aiChoice";
import { CodexLaunch, NEW_CODEX_SESSION_COMMAND, pairCodexLaunches, resumeCodexCommand } from "./codexLaunch";
import { GroupRef } from "./registry";
import { isCodexSession } from "./codexRollout";
import { displayTitle, SessionMeta } from "./indexer";
import { LiveSession } from "./liveParse";
import { GIT_BASH_MISSING_MESSAGE, resolveLoginShell } from "./loginShell";
import { sessionIdsByTerminalPid } from "./processAncestry";
import { TmuxPane, tmuxAttachCommand } from "./processLocation";
import { ClaudeAncestry, isProcessAlive } from "./processTable";
import { matchTerminal, SessionSwitch, TerminalTracking } from "./terminalMatching";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUSPEND_TIMEOUT_MS = 8_000;
const CLEAR_INPUT_LINE = "\x15";
const SUBMIT_KEY = "\r";
const SUBMIT_DELAY_MS = 200;
const TERMINAL_ICON_COLOR_ID = "overseer.terminalIcon";
export const SESSION_ID_ENV_VAR = "OVERSEER_SESSION_ID";

// Terminals revived after a window reload can lose their env, so they are matched to sessions by pid instead.
// A terminal whose session changed under it is also here, and this entry wins over its stale env.
const terminalTrackings = new WeakMap<vscode.Terminal, TerminalTracking>();
const claudeAncestry = new ClaudeAncestry();

function envSessionIdOf(terminal: vscode.Terminal): string | undefined {
  const creationOptions = terminal.creationOptions as vscode.TerminalOptions;
  return creationOptions.env?.[SESSION_ID_ENV_VAR] ?? undefined;
}

// VS Code auto-locks terminal editor groups, and a locked group takes new tabs only when named, so name the current one.
export function activeEditorColumn(): vscode.ViewColumn {
  return vscode.window.tabGroups.activeTabGroup.viewColumn;
}

export function sessionIdOfTerminal(terminal: vscode.Terminal): string | undefined {
  const envSessionId = envSessionIdOf(terminal);
  return (
    adoptedCodexSessionIds.get(terminal) ??
    terminalTrackings.get(terminal)?.adoptedSessionId ??
    persistedCodexAdoptionOf(envSessionId) ??
    envSessionId
  );
}

const CODEX_LAUNCH_ID_PREFIX = "codex-launch-";
const AGY_LAUNCH_ID_PREFIX = "agy-launch-";
const CLI_ENV_VAR = "OVERSEER_CLI";
const CODEX_CLI_NAME = "codex";
const CODEX_ADOPTIONS_KEY = "overseer.codexLaunchAdoptions";

interface PendingCodexLaunch extends CodexLaunch {
  groupRef: GroupRef | undefined;
  sessionName: string | undefined;
}

export interface AdoptedCodexLaunch {
  sessionId: string;
  groupRef: GroupRef | undefined;
  sessionName: string | undefined;
}

const pendingCodexLaunches = new Map<vscode.Terminal, PendingCodexLaunch>();
const adoptedCodexSessionIds = new WeakMap<vscode.Terminal, string>();
let codexAdoptionStore: vscode.Memento | undefined;

// A window reload drops in-memory adoptions, so each one is saved by the launch id in its terminal's env.
export function useCodexAdoptionStore(workspaceState: vscode.Memento): void {
  codexAdoptionStore = workspaceState;
}

function persistedCodexAdoptionOf(envSessionId: string | undefined): string | undefined {
  if (envSessionId === undefined || !envSessionId.startsWith(CODEX_LAUNCH_ID_PREFIX)) {
    return undefined;
  }
  return codexAdoptionStore?.get<Record<string, string>>(CODEX_ADOPTIONS_KEY, {})[envSessionId];
}

async function persistCodexAdoptions(adoptedSessionIdsByLaunchId: Record<string, string>): Promise<void> {
  if (codexAdoptionStore === undefined) {
    return;
  }
  const openLaunchIds = new Set(vscode.window.terminals.map(envSessionIdOf));
  const savedAdoptions = codexAdoptionStore.get<Record<string, string>>(CODEX_ADOPTIONS_KEY, {});
  const openAdoptions = Object.entries({ ...savedAdoptions, ...adoptedSessionIdsByLaunchId }).filter(([launchId]) =>
    openLaunchIds.has(launchId),
  );
  await codexAdoptionStore.update(CODEX_ADOPTIONS_KEY, Object.fromEntries(openAdoptions));
}

// The Claude-only guards check the terminal too, since a Codex terminal can be unknown to the live monitor.
export function isCodexTerminal(terminal: vscode.Terminal): boolean {
  const creationOptions = terminal.creationOptions as vscode.TerminalOptions;
  return creationOptions.env?.[CLI_ENV_VAR] === CODEX_CLI_NAME;
}

export function isCodexRow(sessionId: string, liveSession: LiveSession | undefined): boolean {
  const terminal = findSessionTerminal(sessionId);
  return isCodexSession(liveSession) || (terminal !== undefined && isCodexTerminal(terminal));
}

export function startNewCodexSession(
  cwd: string,
  groupRef: GroupRef | undefined,
  sessionName: string | undefined,
  log: vscode.OutputChannel,
): vscode.Terminal {
  log.appendLine(`Starting new Codex session in ${cwd}`);
  const terminalName = sessionName ?? "GPT";
  const terminal = launchCliTerminal(terminalName, cwd, `${CODEX_LAUNCH_ID_PREFIX}${randomUUID()}`, NEW_CODEX_SESSION_COMMAND, {
    [CLI_ENV_VAR]: CODEX_CLI_NAME,
  });
  pendingCodexLaunches.set(terminal, { cwd, launchedAtMs: Date.now(), groupRef, sessionName });
  return terminal;
}

// Antigravity sessions are not tracked yet, so the terminal is a plain launch with no session to adopt.
export function startNewAgySession(
  agyCommand: string,
  cwd: string,
  sessionName: string | undefined,
  log: vscode.OutputChannel,
): vscode.Terminal {
  log.appendLine(`Starting new Antigravity session in ${cwd}`);
  return launchCliTerminal(sessionName ?? "Antigravity", cwd, `${AGY_LAUNCH_ID_PREFIX}${randomUUID()}`, agyCommand, {
    [CLI_ENV_VAR]: AGY_BINARY_NAME,
  });
}

export function adoptCodexTerminals(liveSessions: LiveSession[]): AdoptedCodexLaunch[] {
  const openTerminals = new Set(vscode.window.terminals);
  for (const launchedTerminal of [...pendingCodexLaunches.keys()].filter((terminal) => !openTerminals.has(terminal))) {
    pendingCodexLaunches.delete(launchedTerminal);
  }
  const unclaimedCodexSessions = liveSessions.filter(
    (liveSession) => isCodexSession(liveSession) && findSessionTerminal(liveSession.sessionId) === undefined,
  );
  const launches = [...pendingCodexLaunches].map(([terminal, launch]) => ({ ...launch, terminal }));
  const adoptedSessionIdsByLaunchId: Record<string, string> = {};
  const adoptedLaunches: AdoptedCodexLaunch[] = [];
  for (const { launch, codexSession } of pairCodexLaunches(launches, unclaimedCodexSessions)) {
    adoptedCodexSessionIds.set(launch.terminal, codexSession.sessionId);
    pendingCodexLaunches.delete(launch.terminal);
    const launchId = envSessionIdOf(launch.terminal);
    if (launchId !== undefined) {
      adoptedSessionIdsByLaunchId[launchId] = codexSession.sessionId;
    }
    adoptedLaunches.push({ sessionId: codexSession.sessionId, groupRef: launch.groupRef, sessionName: launch.sessionName });
  }
  if (adoptedLaunches.length > 0) {
    void persistCodexAdoptions(adoptedSessionIdsByLaunchId);
  }
  return adoptedLaunches;
}

export function findSessionTerminal(sessionId: string): vscode.Terminal | undefined {
  return vscode.window.terminals.find((terminal) => sessionIdOfTerminal(terminal) === sessionId);
}

export interface TerminalMatchSummary {
  adoptedAny: boolean;
  releasedAny: boolean;
  sessionSwitches: SessionSwitch[];
}

// On macOS and Linux the terminal execs claude, so its process ID is Claude's pid; on Windows Claude runs a few processes below it.
// A plain shell has no Claude pid, so its pid is saved at launch and matched here.
export async function matchTerminalsToSessions(
  liveSessions: Map<string, LiveSession>,
  shellPidsBySessionId: Record<string, number | undefined>,
): Promise<TerminalMatchSummary> {
  const claudeSessions = [...liveSessions.values()].filter(
    (liveSession): liveSession is LiveSession & { pid: number } => liveSession.pid !== undefined,
  );
  const ancestorPidsByClaudePid = await claudeAncestry.ancestorsOf(claudeSessions.map((liveSession) => liveSession.pid));
  const matchInput = {
    liveClaudePidBySessionId: new Map(claudeSessions.map((liveSession) => [liveSession.sessionId, liveSession.pid])),
    sessionIdByTerminalPid: sessionIdsByTerminalPid(
      claudeSessions.map((liveSession) => ({
        sessionId: liveSession.sessionId,
        pid: liveSession.pid,
        ancestorPids: ancestorPidsByClaudePid.get(liveSession.pid) ?? [],
      })),
    ),
    shellPidsBySessionId,
    isPidAlive: isProcessAlive,
  };
  const summary: TerminalMatchSummary = { adoptedAny: false, releasedAny: false, sessionSwitches: [] };
  for (const terminal of vscode.window.terminals) {
    const tracking = terminalTrackings.get(terminal) ?? { adoptedSessionId: undefined, claudePid: undefined, isReleasable: false };
    const result = matchTerminal(
      { ...tracking, terminalPid: await terminal.processId, envSessionId: envSessionIdOf(terminal) },
      matchInput,
    );
    terminalTrackings.set(terminal, result.tracking);
    summary.adoptedAny ||= result.isAdopted;
    summary.releasedAny ||= result.isReleased;
    if (result.sessionSwitch !== undefined) {
      summary.sessionSwitches.push(result.sessionSwitch);
    }
  }
  return summary;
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
    return launchCliTerminal(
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
  return launchCliTerminal(displayTitle(meta), meta.resumeCwd, meta.sessionId, `claude --resume ${meta.sessionId}`);
}

export function resumeCodexSession(codexSession: LiveSession, title: string, log: vscode.OutputChannel): vscode.Terminal | undefined {
  const openTerminal = findSessionTerminal(codexSession.sessionId);
  if (openTerminal) {
    openTerminal.show();
    return openTerminal;
  }
  const resumeCommand = resumeCodexCommand(codexSession.sessionId);
  if (resumeCommand === undefined) {
    void vscode.window.showErrorMessage(`Overseer: "${codexSession.sessionId}" is not a session ID Codex can resume.`);
    return undefined;
  }
  if (codexSession.cwd === undefined || !fs.existsSync(codexSession.cwd)) {
    void vscode.window.showErrorMessage(`Overseer: can't find the folder Codex session ${codexSession.sessionId} ran in.`);
    return undefined;
  }
  log.appendLine(`Resuming Codex session ${codexSession.sessionId} in ${codexSession.cwd}`);
  return launchCliTerminal(title, codexSession.cwd, codexSession.sessionId, resumeCommand, { [CLI_ENV_VAR]: CODEX_CLI_NAME });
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
  return launchCliTerminal(sessionName ?? "New session", cwd, sessionId, claudeCommand);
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
    location: { viewColumn: activeEditorColumn() },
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
  return launchCliTerminal(displayTitle(meta), attachCwdOf(meta), meta.sessionId, `claude attach ${agentId}`);
}

export function attachTmuxPane(meta: SessionMeta, pane: TmuxPane, log: vscode.OutputChannel): vscode.Terminal | undefined {
  const attachCommand = tmuxAttachCommand(pane);
  if (attachCommand === undefined) {
    void vscode.window.showErrorMessage(`Overseer: "${pane.paneId}" is not a tmux pane ID Overseer can attach to.`);
    return undefined;
  }
  log.appendLine(`Attaching tmux pane ${pane.paneId} (${meta.sessionId})`);
  return launchCliTerminal(displayTitle(meta), attachCwdOf(meta), meta.sessionId, attachCommand);
}

export async function findTerminalByPid(pids: number[]): Promise<vscode.Terminal | undefined> {
  for (const terminal of vscode.window.terminals) {
    const terminalPid = await terminal.processId;
    if (terminalPid !== undefined && pids.includes(terminalPid)) {
      return terminal;
    }
  }
  return undefined;
}

function attachCwdOf(meta: SessionMeta): string {
  return meta.resumeCwd !== undefined && fs.existsSync(meta.resumeCwd) ? meta.resumeCwd : meta.startCwd;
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

// The CLI runs as the shell's own command, so exiting it ends the process and VS Code closes the tab.
function launchCliTerminal(
  title: string,
  cwd: string,
  sessionId: string,
  cliCommand: string,
  extraEnv: Record<string, string> = {},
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
    shellArgs: ["-l", "-i", "-c", launchShellCommand(cliCommand)],
    env: { ...extraEnv, [SESSION_ID_ENV_VAR]: sessionId },
    location: { viewColumn: activeEditorColumn() },
    iconPath: new vscode.ThemeIcon("terminal"),
    color: new vscode.ThemeColor(TERMINAL_ICON_COLOR_ID),
  });
  terminal.show();
  return terminal;
}
