import * as fs from "fs";
import * as vscode from "vscode";
import { newSessionCommand } from "./claudeLaunch";
import {
  AGY_LAUNCH_ID_PREFIX,
  CLI_ENV_VAR,
  cliEnvOf,
  CODEX_LAUNCH_ID_PREFIX,
  hostedProgram,
  isCliLaunchId,
  loginShellArgs,
  SESSION_ID_ENV_VAR,
} from "./cliProgram";
import { randomUUID } from "crypto";
import { AGY_BINARY_NAME, CLAUDE_BINARY_NAME, CODEX_BINARY_NAME } from "./aiChoice";
import { nextAgyFolderWaitEndMs, pairAgyLaunches, resumeAgyCommand } from "./agyLaunch";
import { isAgySession } from "./agyTranscript";
import { isNonClaudeSession } from "./cliSessions";
import { codexSessionStartMs, NEW_CODEX_SESSION_COMMAND, pairCodexLaunches, resumeCodexCommand } from "./codexLaunch";
import { CliLaunch, LaunchFacts, launchesThatMayRun, launchFactsOf } from "./launchPairing";
import { HostedSession } from "../host/src/protocol";
import { HOST_DIR_ENV_VAR, hostDir } from "../host/src/hostEndpoint";
import { askHost, endHostedSession, hostedSession, hostedSessions, refreshHostedSessions, renameHostedSession } from "./hostedSessions";
import { hostTabClient, isMobileOn, startInHost } from "./hostLaunch";
import { matchHostedTerminals } from "./hostedTerminalMatching";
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
const HOSTED_EXIT_POLL_MS = 200;
const TERMINAL_PID_WAIT_MS = 1_000;
const STARTING_LAUNCH_RETRY_MS = 2_000;
const TERMINAL_ICON_COLOR_ID = "overseer.terminalIcon";

// Terminals revived after a window reload can lose their env, so they are matched to sessions by pid instead.
// A terminal whose session changed under it is also here, and this entry wins over its stale env.
const terminalTrackings = new WeakMap<vscode.Terminal, TerminalTracking>();
const claudeAncestry = new ClaudeAncestry();
// VS Code keeps a tab open when its program fails, and its exitStatus stays empty until the tab closes.
const endedTerminals = new WeakSet<vscode.Terminal>();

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
    (envSessionId === undefined ? undefined : adoptedCliSessionIds.get(envSessionId)) ??
    terminalTrackings.get(terminal)?.adoptedSessionId ??
    persistedCliAdoptionOf(envSessionId) ??
    envSessionId
  );
}

const NON_CLAUDE_CLI_NAMES = new Set([CODEX_BINARY_NAME, AGY_BINARY_NAME]);
const CLI_ADOPTIONS_KEY = "overseer.codexLaunchAdoptions";

interface PendingCliLaunch extends CliLaunch {
  launchId: string;
  cliName: string;
  groupRef: GroupRef | undefined;
  sessionName: string | undefined;
}

export interface AdoptedCliLaunch {
  sessionId: string;
  groupRef: GroupRef | undefined;
  sessionName: string | undefined;
}

const pendingCliLaunches = new Map<string, PendingCliLaunch>();
const adoptedCliSessionIds = new Map<string, string>();
let cliAdoptionStore: vscode.Memento | undefined;

const hostStarts = new Map<string, Promise<void>>();
let isHostFailureTold = false;

// A window reload drops in-memory adoptions, so each one is saved by the launch id in its terminal's env.
export function useCliAdoptionStore(workspaceState: vscode.Memento): void {
  cliAdoptionStore = workspaceState;
}

function persistedCliAdoptionOf(envSessionId: string | undefined): string | undefined {
  if (envSessionId === undefined || !isCliLaunchId(envSessionId)) {
    return undefined;
  }
  return cliAdoptionStore?.get<Record<string, string>>(CLI_ADOPTIONS_KEY, {})[envSessionId];
}

function otherCliSessionIdOf(hostedSessionId: string): string | undefined {
  return isCliLaunchId(hostedSessionId)
    ? (adoptedCliSessionIds.get(hostedSessionId) ?? persistedCliAdoptionOf(hostedSessionId))
    : hostedSessionId;
}

async function persistCliAdoptions(adoptedSessionIdsByLaunchId: Record<string, string>): Promise<void> {
  if (cliAdoptionStore === undefined) {
    return;
  }
  const openLaunchIds = new Set([...vscode.window.terminals.map(envSessionIdOf), ...hostedSessions().map(({ launchId }) => launchId)]);
  const savedAdoptions = cliAdoptionStore.get<Record<string, string>>(CLI_ADOPTIONS_KEY, {});
  const openAdoptions = Object.entries({ ...savedAdoptions, ...adoptedSessionIdsByLaunchId }).filter(([launchId]) =>
    openLaunchIds.has(launchId),
  );
  await cliAdoptionStore.update(CLI_ADOPTIONS_KEY, Object.fromEntries(openAdoptions));
}

// The Claude-only guards check the terminal too, since another AI's terminal can be unknown to the live monitor.
export function isNonClaudeTerminal(terminal: vscode.Terminal): boolean {
  const creationOptions = terminal.creationOptions as vscode.TerminalOptions;
  const cliName = creationOptions.env?.[CLI_ENV_VAR];
  return typeof cliName === "string" && NON_CLAUDE_CLI_NAMES.has(cliName);
}

export function cliNameOfRow(sessionId: string, liveSession: LiveSession | undefined): string {
  if (isCodexSession(liveSession)) {
    return CODEX_BINARY_NAME;
  }
  if (isAgySession(liveSession)) {
    return AGY_BINARY_NAME;
  }
  const terminalOptions = findSessionTerminal(sessionId)?.creationOptions as vscode.TerminalOptions | undefined;
  return hostedSession(sessionId)?.cli ?? terminalOptions?.env?.[CLI_ENV_VAR] ?? CLAUDE_BINARY_NAME;
}

export function isNonClaudeRow(sessionId: string, liveSession: LiveSession | undefined): boolean {
  const terminal = findSessionTerminal(sessionId);
  const hostedCli = hostedSession(sessionId)?.cli;
  return (
    isNonClaudeSession(liveSession) ||
    (terminal !== undefined && isNonClaudeTerminal(terminal)) ||
    (hostedCli !== undefined && NON_CLAUDE_CLI_NAMES.has(hostedCli))
  );
}

export function startNewCodexSession(
  cwd: string,
  groupRef: GroupRef | undefined,
  sessionName: string | undefined,
  log: vscode.OutputChannel,
): vscode.Terminal {
  log.appendLine(`Starting new Codex session in ${cwd}`);
  const launchId = `${CODEX_LAUNCH_ID_PREFIX}${randomUUID()}`;
  const cliName = CODEX_BINARY_NAME;
  const terminal = launchSession({ title: sessionName ?? "GPT", cwd, sessionId: launchId, cliCommand: NEW_CODEX_SESSION_COMMAND, cliName });
  pendingCliLaunches.set(launchId, { launchId, cliName, cwd, launchedAtMs: Date.now(), groupRef, sessionName });
  return terminal;
}

export function startNewAgySession(
  agyCommand: string,
  cwd: string,
  groupRef: GroupRef | undefined,
  sessionName: string | undefined,
  log: vscode.OutputChannel,
): vscode.Terminal {
  log.appendLine(`Starting new Antigravity session in ${cwd}`);
  const launchId = `${AGY_LAUNCH_ID_PREFIX}${randomUUID()}`;
  const cliName = AGY_BINARY_NAME;
  const terminal = launchSession({ title: sessionName ?? "Antigravity", cwd, sessionId: launchId, cliCommand: agyCommand, cliName });
  pendingCliLaunches.set(launchId, { launchId, cliName, cwd, launchedAtMs: Date.now(), groupRef, sessionName });
  return terminal;
}

// A launch made before this window opened left only its session in the host.
function unadoptedHostedLaunches(): PendingCliLaunch[] {
  return hostedSessions()
    .filter(({ sessionId }) => isCliLaunchId(sessionId) && !pendingCliLaunches.has(sessionId) && otherCliSessionIdOf(sessionId) === undefined)
    .map((hosted) => ({
      launchId: hosted.sessionId,
      cliName: hosted.cli ?? "",
      cwd: hosted.cwd,
      launchedAtMs: hosted.startedAtMs,
      ...launchFactsOf(hosted),
      groupRef: undefined,
      sessionName: hosted.name,
    }));
}

function factsOfWindowLaunch(launchId: string): LaunchFacts {
  const hosted = hostedSession(launchId);
  if (hosted !== undefined) {
    return launchFactsOf(hosted);
  }
  const launchTab = findSessionTerminal(launchId);
  const isHostYetToTell = hostStarts.has(launchId) || (launchTab !== undefined && isHostViewer(launchTab));
  return isHostYetToTell ? { answeredAtMs: [], isStarting: true } : {};
}

function unpairedLaunches(cliName: string): PendingCliLaunch[] {
  const windowLaunches = [...pendingCliLaunches.values()].map((launch) => ({ ...launch, ...factsOfWindowLaunch(launch.launchId) }));
  return [...windowLaunches, ...unadoptedHostedLaunches()].filter((launch) => launch.cliName === cliName);
}

// The launch ids of programs that may already run this session, though Overseer could not tie them to it for sure.
export function unpairedLaunchesThatMayRun(liveSession: LiveSession): string[] {
  const cliName = isCodexSession(liveSession) ? CODEX_BINARY_NAME : AGY_BINARY_NAME;
  const startedAtMs = isCodexSession(liveSession) ? codexSessionStartMs(liveSession.sessionId) : liveSession.startedAtMs;
  return launchesThatMayRun(unpairedLaunches(cliName), { ...liveSession, startedAtMs }).map(({ launchId }) => launchId);
}

// Another window can tie a launch of this one to its chat first, and the host then knows it by the chat's id.
function launchesPairedElsewhere(): { launch: PendingCliLaunch; session: { sessionId: string } }[] {
  return hostedSessions().flatMap(({ launchId, sessionId }) => {
    const launch = pendingCliLaunches.get(launchId);
    return launch === undefined || launchId === sessionId ? [] : [{ launch, session: { sessionId } }];
  });
}

export function adoptCliTerminals(liveSessions: LiveSession[]): AdoptedCliLaunch[] {
  const adoptedSessionIdsByLaunchId: Record<string, string> = {};
  const adoptedLaunches: AdoptedCliLaunch[] = [];
  const adopt = ({ launch, session: { sessionId } }: { launch: PendingCliLaunch; session: { sessionId: string } }): void => {
    adoptedCliSessionIds.set(launch.launchId, sessionId);
    pendingCliLaunches.delete(launch.launchId);
    adoptedSessionIdsByLaunchId[launch.launchId] = sessionId;
    adoptedLaunches.push({ sessionId, groupRef: launch.groupRef, sessionName: launch.sessionName });
  };
  launchesPairedElsewhere().forEach(adopt);
  for (const launchId of [...pendingCliLaunches.keys()].filter((pendingId) => !isSessionRunningHere(pendingId))) {
    pendingCliLaunches.delete(launchId);
  }
  const unclaimedSessions = liveSessions.filter((liveSession) => !isSessionRunningHere(liveSession.sessionId));
  const codexPairs = pairCodexLaunches(unpairedLaunches(CODEX_BINARY_NAME), unclaimedSessions.filter(isCodexSession)).map(
    ({ launch, codexSession }) => ({ launch, session: codexSession }),
  );
  const agyPairs = pairAgyLaunches(unpairedLaunches(AGY_BINARY_NAME), unclaimedSessions.filter(isAgySession));
  [...codexPairs, ...agyPairs].forEach(adopt);
  if (adoptedLaunches.length > 0) {
    void persistCliAdoptions(adoptedSessionIdsByLaunchId);
  }
  return adoptedLaunches;
}

export function nextCliAdoptionRetryMs(): number | undefined {
  const agyLaunches = [...pendingCliLaunches.values()].filter((launch) => launch.cliName === AGY_BINARY_NAME);
  const isAnyStarting = unpairedLaunches(CODEX_BINARY_NAME).some(({ isStarting }) => isStarting);
  const retriesAtMs = [nextAgyFolderWaitEndMs(agyLaunches), isAnyStarting ? Date.now() + STARTING_LAUNCH_RETRY_MS : undefined];
  const plannedAtMs = retriesAtMs.filter((atMs) => atMs !== undefined);
  return plannedAtMs.length === 0 ? undefined : Math.min(...plannedAtMs);
}

export function findSessionTerminal(sessionId: string): vscode.Terminal | undefined {
  return vscode.window.terminals.find((terminal) => !endedTerminals.has(terminal) && sessionIdOfTerminal(terminal) === sessionId);
}

// A terminal that failed to launch never gives its pid.
async function startedPidOf(terminal: vscode.Terminal): Promise<number | undefined> {
  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => (timeoutHandle = setTimeout(() => resolve(undefined), TERMINAL_PID_WAIT_MS)));
  try {
    return await Promise.race([terminal.processId, timeout]);
  } finally {
    clearTimeout(timeoutHandle);
  }
}

// Returns whether any open tab's program ended, or was relaunched in its tab, since the last call.
export async function noteEndedTerminals(): Promise<boolean> {
  const changes = await Promise.all(
    vscode.window.terminals.map(async (terminal) => {
      const terminalPid = await startedPidOf(terminal);
      const isEnded = terminalPid !== undefined && !isProcessAlive(terminalPid);
      if (isEnded === endedTerminals.has(terminal)) {
        return false;
      }
      if (isEnded) {
        endedTerminals.add(terminal);
      } else {
        endedTerminals.delete(terminal);
      }
      return true;
    }),
  );
  return changes.includes(true);
}

// A change in the host's list updates the sidebar through onDidChangeHostedSessions. Returns whether a tab changed.
export async function checkTabsAndHost(): Promise<boolean> {
  const [isTabChanged] = await Promise.all([noteEndedTerminals(), refreshHostedSessions()]);
  return isTabChanged;
}

export function isSessionHosted(sessionId: string): boolean {
  return hostedEntryOf(sessionId) !== undefined || hostStarts.has(sessionId);
}

// The host keeps the launch id of an adopted session for as long as it can't be renamed.
function hostedEntryOf(sessionId: string): HostedSession | undefined {
  return hostedSession(sessionId) ?? hostedSessions().find((hosted) => isCliLaunchId(hosted.sessionId) && otherCliSessionIdOf(hosted.sessionId) === sessionId);
}

// Its program runs in the host, so closing the tab ends nothing.
function isHostViewer(terminal: vscode.Terminal): boolean {
  return (terminal.creationOptions as vscode.TerminalOptions).env?.[HOST_DIR_ENV_VAR] !== undefined;
}

// The host runs a session for every window, so one without a tab still counts as running here.
export function isSessionRunningHere(sessionId: string): boolean {
  return findSessionTerminal(sessionId) !== undefined || isSessionHosted(sessionId);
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
  await refreshHostedSessions();
  const sessionsInHost = hostedSessions();
  const ancestorPidsByPid = await claudeAncestry.ancestorsOf([
    ...claudeSessions.map((liveSession) => liveSession.pid),
    ...sessionsInHost.flatMap(({ clientPids }) => clientPids),
  ]);
  const claudeSessionIdByPid = sessionIdsByTerminalPid(
    claudeSessions.map((liveSession) => ({
      sessionId: liveSession.sessionId,
      pid: liveSession.pid,
      ancestorPids: ancestorPidsByPid.get(liveSession.pid) ?? [],
    })),
  );
  const { claudeSessionIdByTerminalPid, otherCliSessionIdByTerminalPid, unlistedClaudeSessionIdByTerminalPid } = matchHostedTerminals(
    sessionsInHost,
    ancestorPidsByPid,
    claudeSessionIdByPid,
    otherCliSessionIdOf,
  );
  const matchInput = {
    liveClaudePidBySessionId: new Map(claudeSessions.map((liveSession) => [liveSession.sessionId, liveSession.pid])),
    sessionIdByTerminalPid: new Map([...claudeSessionIdByTerminalPid, ...claudeSessionIdByPid]),
    shellPidsBySessionId,
    isPidAlive: isProcessAlive,
  };
  // A launched Codex or Antigravity tab is paired by its env, so only a tab that lost its env asks the host.
  const revivedMatchInput = {
    ...matchInput,
    sessionIdByTerminalPid: new Map([
      ...otherCliSessionIdByTerminalPid,
      ...unlistedClaudeSessionIdByTerminalPid,
      ...matchInput.sessionIdByTerminalPid,
    ]),
  };
  const summary: TerminalMatchSummary = { adoptedAny: false, releasedAny: await noteEndedTerminals(), sessionSwitches: [] };
  for (const terminal of vscode.window.terminals) {
    const tracking = terminalTrackings.get(terminal) ?? { adoptedSessionId: undefined, claudePid: undefined, isReleasable: false };
    const envSessionId = envSessionIdOf(terminal);
    const terminalPid = await terminal.processId;
    const result = matchTerminal(
      { ...tracking, terminalPid, envSessionId },
      envSessionId === undefined ? revivedMatchInput : matchInput,
    );
    terminalTrackings.set(terminal, result.tracking);
    summary.adoptedAny ||= result.isAdopted;
    summary.releasedAny ||= result.isReleased;
    if (result.sessionSwitch !== undefined) {
      summary.sessionSwitches.push(result.sessionSwitch);
    }
  }
  summary.sessionSwitches.push(...(await followHostedSessions(sessionsInHost, claudeSessionIdByPid)));
  return summary;
}

// Gives the host the real ids of the launches this window has adopted, so opening such a session finds its program.
export async function followAdoptedLaunches(): Promise<void> {
  await followHostedSessions(hostedSessions(), new Map());
}

// The host must know a session by its current id, or it could not refuse a second process on that transcript.
async function followHostedSessions(sessionsInHost: HostedSession[], claudeSessionIdByPid: Map<number, string>): Promise<SessionSwitch[]> {
  const switchesWithoutTab: SessionSwitch[] = [];
  for (const { sessionId, cli, pid } of sessionsInHost) {
    const isClaude = cli === undefined || !NON_CLAUDE_CLI_NAMES.has(cli);
    const currentSessionId = isClaude ? claudeSessionIdByPid.get(pid) : otherCliSessionIdOf(sessionId);
    if (currentSessionId === undefined || currentSessionId === sessionId || !(await renameHostedSession(sessionId, currentSessionId))) {
      continue;
    }
    if (isClaude && findSessionTerminal(sessionId) === undefined && findSessionTerminal(currentSessionId) === undefined) {
      switchesWithoutTab.push({ fromSessionId: sessionId, toSessionId: currentSessionId });
    }
  }
  return switchesWithoutTab;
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
    return launchSession({
      title: `${displayTitle(meta)} (fork)`,
      cwd: meta.resumeCwd,
      sessionId: forkSessionId,
      cliCommand: `claude --resume ${meta.sessionId} --fork-session --session-id ${forkSessionId}`,
    });
  }

  const openTerminal = showRunningSession(meta.sessionId, displayTitle(meta));
  if (openTerminal) {
    return openTerminal;
  }

  log.appendLine(`Resuming ${meta.sessionId} in ${meta.resumeCwd}`);
  return launchSession({
    title: displayTitle(meta),
    cwd: meta.resumeCwd,
    sessionId: meta.sessionId,
    cliCommand: `claude --resume ${meta.sessionId}`,
    isResume: true,
  });
}

export function resumeCodexSession(codexSession: LiveSession, title: string, log: vscode.OutputChannel): vscode.Terminal | undefined {
  const openTerminal = showRunningSession(codexSession.sessionId, title);
  if (openTerminal) {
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
  return launchSession({
    title,
    cwd: codexSession.cwd,
    sessionId: codexSession.sessionId,
    cliCommand: resumeCommand,
    cliName: CODEX_BINARY_NAME,
    isResume: true,
  });
}

export function resumeAgySession(
  agySession: LiveSession,
  agyCommand: string,
  title: string,
  log: vscode.OutputChannel,
): vscode.Terminal | undefined {
  const openTerminal = showRunningSession(agySession.sessionId, title);
  if (openTerminal) {
    return openTerminal;
  }
  const resumeCommand = resumeAgyCommand(agyCommand, agySession.sessionId);
  if (resumeCommand === undefined) {
    void vscode.window.showErrorMessage(`Overseer: "${agySession.sessionId}" is not a conversation ID Antigravity can resume.`);
    return undefined;
  }
  if (agySession.cwd === undefined || !fs.existsSync(agySession.cwd)) {
    void vscode.window.showErrorMessage(`Overseer: can't find the folder Antigravity conversation ${agySession.sessionId} ran in.`);
    return undefined;
  }
  log.appendLine(`Resuming Antigravity conversation ${agySession.sessionId} in ${agySession.cwd}`);
  return launchSession({
    title,
    cwd: agySession.cwd,
    sessionId: agySession.sessionId,
    cliCommand: resumeCommand,
    cliName: AGY_BINARY_NAME,
    isResume: true,
  });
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
  return launchSession({ title: sessionName ?? "New session", cwd, sessionId, cliCommand: claudeCommand });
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

export interface SessionKeyboard {
  type(text: string): Promise<void>;
}

function terminalKeyboard(terminal: vscode.Terminal): SessionKeyboard {
  return { type: async (text) => terminal.sendText(text, false) };
}

// The host types straight into the session, so it needs no tab, and a tab still attaching can't lose the text.
export function sessionKeyboard(sessionId: string): SessionKeyboard | undefined {
  if (hostedSession(sessionId) !== undefined) {
    return { type: (text) => askHost({ type: "type", sessionId, data: text }) };
  }
  const terminal = findSessionTerminal(sessionId);
  return terminal && terminalKeyboard(terminal);
}

// Clears any half-typed draft first so the slash command isn't appended to it and sent as a prompt.
// Enter goes in its own write after a pause: Claude reads text and Enter in one chunk as a paste and drops the Enter.
export async function sendSlashCommand(keyboard: SessionKeyboard, slashCommand: string): Promise<void> {
  await keyboard.type(CLEAR_INPUT_LINE);
  await keyboard.type(slashCommand);
  await new Promise((resolve) => setTimeout(resolve, SUBMIT_DELAY_MS));
  await keyboard.type(SUBMIT_KEY);
}

// Returns false, and tells the user, when the session may still be running.
export async function suspendSession(sessionId: string, title: string): Promise<boolean> {
  return endIfHosted(sessionId, title, async () => {
    await askToExit(sessionId);
    await endHostedWithTabs(sessionId);
  }, async () => {
    const terminal = findSessionTerminal(sessionId);
    if (terminal !== undefined) {
      await suspendTerminal(terminal);
    }
    return true;
  });
}

// Returns false, and tells the user, when the session may still be running.
export async function killSession(sessionId: string, title: string, killUnhosted: () => Promise<boolean>): Promise<boolean> {
  const isKilled = await endIfHosted(sessionId, title, () => endHostedWithTabs(sessionId), killUnhosted);
  if (isKilled) {
    const endedTabs = vscode.window.terminals.filter((terminal) => endedTerminals.has(terminal) && sessionIdOfTerminal(terminal) === sessionId);
    endedTabs.forEach((tab) => tab.dispose());
  }
  return isKilled;
}

// Codex and Antigravity get no /exit, which only Claude is known to take. Returns false when the session may still be
// running, as one that Overseer doesn't run, which is left alone.
export async function endOtherCliSession(sessionId: string, title: string): Promise<boolean> {
  await refreshHostedSessions();
  await followAdoptedLaunches();
  if (!isSessionRunningHere(sessionId)) {
    return false;
  }
  return killSession(sessionId, title, async () => {
    const terminal = findSessionTerminal(sessionId);
    const isPlainTab = terminal !== undefined && envSessionIdOf(terminal) !== undefined && !isHostViewer(terminal);
    if (!isPlainTab && !(await refreshHostedSessions())) {
      tellMayStillRun(title, "The mobile host does not answer.");
      return false;
    }
    terminal?.dispose();
    return true;
  });
}

function tellMayStillRun(title: string, reason: string): void {
  void vscode.window.showErrorMessage(`Overseer: "${title}" may still be running. ${reason}`);
}

async function endIfHosted(
  sessionId: string,
  title: string,
  endHosted: () => Promise<void>,
  endUnhosted: () => Promise<boolean>,
): Promise<boolean> {
  await hostStarts.get(sessionId);
  await refreshHostedSessions();
  if (hostedEntryOf(sessionId) === undefined) {
    return endUnhosted();
  }
  try {
    await endHosted();
    return true;
  } catch (error) {
    await refreshHostedSessions();
    if (hostedEntryOf(sessionId) === undefined) {
      return true;
    }
    tellMayStillRun(title, error instanceof Error ? error.message : String(error));
    return false;
  }
}

async function askToExit(sessionId: string): Promise<void> {
  const keyboard = sessionKeyboard(sessionId);
  if (keyboard === undefined) {
    return;
  }
  await sendSlashCommand(keyboard, "/exit");
  const deadlineMs = Date.now() + SUSPEND_TIMEOUT_MS;
  while (hostedSession(sessionId) !== undefined && Date.now() < deadlineMs) {
    await new Promise((resolve) => setTimeout(resolve, HOSTED_EXIT_POLL_MS));
    await refreshHostedSessions();
  }
}

async function endHostedWithTabs(sessionId: string): Promise<void> {
  const tabs = vscode.window.terminals.filter((terminal) => sessionIdOfTerminal(terminal) === sessionId);
  const hosted = hostedEntryOf(sessionId);
  if (hosted !== undefined) {
    await endHostedSession(hosted.sessionId);
  }
  tabs.forEach((tab) => tab.dispose());
}

// /exit lets Claude shut down cleanly; if the tab is still open after the timeout, close it, which ends the process.
async function suspendTerminal(terminal: vscode.Terminal): Promise<void> {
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
  await sendSlashCommand(terminalKeyboard(terminal), "/exit");
  try {
    if ((await Promise.race([terminalClosed, timedOut])) === "timeout") {
      terminal.dispose();
    }
  } finally {
    closeListener?.dispose();
    clearTimeout(timeoutHandle);
  }
}

interface SessionStart {
  title: string;
  cwd: string;
  sessionId: string;
  cliCommand: string;
  cliName?: string;
  isResume?: boolean;
}

function launchSession(start: SessionStart): vscode.Terminal {
  const { title, cwd, sessionId, cliCommand, cliName } = start;
  const launchInTab = (): vscode.Terminal => launchCliTerminal(title, cwd, sessionId, cliCommand, cliEnvOf(cliName));
  if (!isMobileOn()) {
    return launchInTab();
  }
  const loginShell = resolveLoginShell(process.platform, process.env, fs.existsSync);
  const hostTab = loginShell === undefined ? undefined : openHostTab(start);
  if (loginShell === undefined || hostTab === undefined) {
    tellHostFailure("The mobile host is not running.");
    return launchInTab();
  }
  const hostStart = startHostedSession(start, loginShell, launchInTab).finally(() => hostStarts.delete(sessionId));
  hostStarts.set(sessionId, hostStart);
  return hostTab;
}

async function startHostedSession(start: SessionStart, loginShell: string, launchInTab: () => vscode.Terminal): Promise<void> {
  const { title, cwd, sessionId, cliCommand, cliName, isResume = false } = start;
  const env = { ...cliEnvOf(cliName), [SESSION_ID_ENV_VAR]: sessionId };
  const program = hostedProgram(loginShell, loginShellArgs(cliCommand), env);
  const outcome = await startInHost({ sessionId, cli: cliName ?? CLAUDE_BINARY_NAME, cwd, ...program }, { isResume });
  await refreshHostedSessions();
  if (outcome.kind === "refused") {
    const hostTabs = vscode.window.terminals.filter((terminal) => sessionIdOfTerminal(terminal) === sessionId);
    tellHostFailure(outcome.reason);
    launchInTab();
    hostTabs.forEach((hostTab) => hostTab.dispose());
  } else if (outcome.kind === "unknown") {
    void vscode.window.showErrorMessage(
      `Overseer: the mobile host stopped answering, so "${title}" may or may not have started. It was not started twice.`,
    );
  } else {
    isHostFailureTold = false;
  }
}

function tellHostFailure(reason: string): void {
  if (!isHostFailureTold) {
    isHostFailureTold = true;
    void vscode.window.showWarningMessage(`Overseer Mobile: ${reason} Sessions start in plain tabs until it is back.`);
  }
}

export function forgetHostFailure(): void {
  isHostFailureTold = false;
}

function showRunningSession(sessionId: string, title: string): vscode.Terminal | undefined {
  const openTerminal = findSessionTerminal(sessionId);
  if (openTerminal !== undefined) {
    openTerminal.show();
    return openTerminal;
  }
  // With the switch on, only the host can tell if the session still runs, so the start request asks it.
  const isStarting = hostStarts.has(sessionId);
  if (!isStarting && (isMobileOn() || hostedSession(sessionId) === undefined)) {
    return undefined;
  }
  return showHostedSession(sessionId, title);
}

interface TabOptions {
  isFocusKept?: boolean;
}

function showHostedSession(sessionId: string, title: string, options?: TabOptions): vscode.Terminal | undefined {
  const { cwd, cli, sessionId: hostedId = sessionId } = hostedEntryOf(sessionId) ?? {};
  return openHostTab({ title, sessionId: hostedId, cwd, cliName: cli === CLAUDE_BINARY_NAME ? undefined : cli }, options);
}

// Undefined when the host does not run the session.
export async function attachHostedSession(sessionId: string, title: string, log: vscode.OutputChannel): Promise<vscode.Terminal | undefined> {
  await refreshHostedSessions();
  if (!isSessionHosted(sessionId)) {
    return undefined;
  }
  const openTerminal = findSessionTerminal(sessionId);
  if (openTerminal !== undefined) {
    openTerminal.show();
    return openTerminal;
  }
  log.appendLine(`Showing ${sessionId}, which runs in the host`);
  return showHostedSession(sessionId, title);
}

// The old tab can still be open for a moment, or for good when Claude ran in a shell of the user's, which stays.
// Undefined when the host does not run the session.
export async function replaceTakenOverTab(sessionId: string, title: string, launchPids: number[]): Promise<vscode.Terminal | undefined> {
  await refreshHostedSessions();
  if (hostedSession(sessionId) === undefined) {
    return undefined;
  }
  for (const terminal of vscode.window.terminals.filter((candidate) => sessionIdOfTerminal(candidate) === sessionId)) {
    if (!endedTerminals.has(terminal) && !launchPids.includes((await terminal.processId) ?? 0)) {
      return terminal;
    }
    if (envSessionIdOf(terminal) === undefined) {
      terminalTrackings.delete(terminal);
    } else {
      terminal.dispose();
    }
  }
  return showHostedSession(sessionId, title, { isFocusKept: true });
}

function openHostTab(
  tab: { title: string; sessionId: string; cwd?: string; cliName?: string },
  options: TabOptions = {},
): vscode.Terminal | undefined {
  const tabClient = hostTabClient();
  if (tabClient === undefined) {
    return undefined;
  }
  return openCliTab({
    name: tab.title,
    cwd: tab.cwd !== undefined && fs.existsSync(tab.cwd) ? tab.cwd : undefined,
    shellPath: tabClient.nodePath,
    shellArgs: [tabClient.scriptPath, "tab", tab.sessionId],
    env: { ...cliEnvOf(tab.cliName), [SESSION_ID_ENV_VAR]: tab.sessionId, [HOST_DIR_ENV_VAR]: hostDir() },
  }, options);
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
  return openCliTab({
    name: title,
    cwd,
    shellPath: loginShell,
    shellArgs: loginShellArgs(cliCommand),
    env: { ...extraEnv, [SESSION_ID_ENV_VAR]: sessionId },
  });
}

function openCliTab(options: vscode.TerminalOptions, { isFocusKept = false }: TabOptions = {}): vscode.Terminal {
  const terminal = vscode.window.createTerminal({
    ...options,
    location: { viewColumn: activeEditorColumn(), ...(isFocusKept ? { preserveFocus: true } : {}) },
    iconPath: new vscode.ThemeIcon("terminal"),
    color: new vscode.ThemeColor(TERMINAL_ICON_COLOR_ID),
  });
  terminal.show(isFocusKept);
  return terminal;
}
