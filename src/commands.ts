import { randomUUID } from "crypto";
import * as fs from "fs";
import * as vscode from "vscode";
import { PinnedSession, pinnedSessionTitle } from "./grouping";
import * as path from "path";
import { displayTitle, SessionMeta } from "./indexer";
import { tildePath } from "./paths";
import { resolveAgyCommand, resolveCliBinary } from "./cliBinaries";
import { CLAUDE_MODELS } from "./claudeModels";
import { LiveSessionMonitor } from "./liveSessions";
import { AGY_BINARY_NAME, aiChoice, cachedForMs, detectInstalledClis, InstalledClis, SessionAi, sessionAiName } from "./aiChoice";
import { paneRunningPid, readPidChain, readTmuxPanes, readTty, TmuxPane } from "./processLocation";
import { pickSession } from "./quickPick";
import { Registry } from "./registry";
import { resolveRepos, sessionDirectory } from "./repoSet";
import { createGitRootResolver } from "./gitRoots";
import { SessionIndex } from "./sessionIndex";
import { SessionSummaryService } from "./sessionSummaries";
import {
  attachBackgroundSession,
  attachHostedSession,
  attachTmuxPane,
  endOtherCliSession,
  findSessionTerminal,
  findTerminalByPid,
  isNonClaudeRow,
  isSessionRunningHere,
  killSession,
  openShellTerminal,
  resumeAgySession,
  resumeCodexSession,
  resumeSession,
  sendSlashCommand,
  sessionKeyboard,
  startNewAgySession,
  startNewCodexSession,
  startNewSession,
  unpairedLaunchesThatMayRun,
} from "./terminals";
import { withoutNonClaudeSessions } from "./codexLaunch";
import { newAgySessionCommand } from "./agyLaunch";
import { cliSessionOfRow } from "./cliSessions";
import { isCodexSession } from "./codexRollout";
import { endClaudeProcess, EndResult } from "./endClaudeProcess";
import { LiveSession } from "./liveParse";
import { RepoTreeNode } from "./repoTree";
import { recentFolders } from "./recentFolders";
import { fillPrompt, parseSessionCommands, promptParameters } from "./sessionCommands";
import { AnalyzerMode } from "./analyzerDigest";
import { analyzerFlagRecordOf, analyzerFlagsFile, flagJsonLine, recentUsageOf } from "./analyzerFlags";
import { analyzerUsageFile, AnalyzerUsageRecord } from "./analyzerUsage";
import { AnalyzerPassOutcome, readAnalyzerGateSettings, readAnalyzerModels, SessionAnalyzer } from "./sessionAnalyzer";
import { SessionFocusTracker } from "./sessionFocus";
import { SessionPreview } from "./sessionPreview";
import { askStatusReason, configuredStatuses, pickSessionStatus, shownSessionStatus } from "./sessionStatusView";
import { ShownSessionTitle } from "./sessionTitle";
import { busySessions, confirmStopBusySessions, runningSessionsHere, suspendSessions } from "./suspend";
import { TerminalTabPositions } from "./terminalTabOrder";
import { TicketStartFields, ticketSessionName, ticketStartPrompt } from "./jiraTicketsView";
import { TreeNode } from "./tree";
import { pickTargetWorkspace } from "./workspaceCommands";

export interface CommandDependencies {
  claudeHome: string;
  sessionIndex: SessionIndex;
  liveMonitor: LiveSessionMonitor;
  registry: Registry;
  summaryService: SessionSummaryService;
  sessionViews: vscode.TreeView<TreeNode>[];
  sessionPreview: SessionPreview;
  pinnedSessions: () => PinnedSession[];
  sessionAnalyzer: SessionAnalyzer;
  sessionFocus: SessionFocusTracker;
  shownTitle: (sessionId: string) => ShownSessionTitle;
  // Ties Codex and Antigravity launches to their sessions with what the host knows now.
  adoptCliSessions: () => Promise<void>;
  log: vscode.OutputChannel;
}

type SessionNode = Extract<TreeNode, { kind: "session" }>;
type GroupNode = Extract<TreeNode, { kind: "group" }>;

const FORK_CHOICE = "Fork a Copy Here";
const ATTACH_CHOICE = "Attach Here";
const OPEN_HERE_CHOICE = "Open Here";
const SWITCH_OR_FORK_DETAIL =
  "Resuming it here would run two copies of the same conversation. Switch to the other one, or fork a copy with its own session ID.";
const OPEN_PANE_OR_FORK_DETAIL =
  "Resuming it here would run two copies of the same conversation. Open that tmux pane here, or fork a copy with its own session ID.";
const OTHER_WINDOW_DETAIL =
  "VS Code can't focus a terminal in another window or app, so switch to it there. Resuming it here would run two copies of the same conversation, so fork a copy with its own session ID instead.";
const SUSPEND_ANYWAY_CHOICE = "Suspend Anyway";
const RESUME_ANYWAY_CHOICE = "Resume Anyway";
const SHOW_RUNNING_CHOICE = "Show Running Session";
// Codex has no per-session process to ask, so a session written to this recently may still be open in another client.
const CODEX_OTHER_CLIENT_RECENT_MS = 5 * 60_000;
const DOUBLE_CLICK_WINDOW_MS = 400;
const INSTALLED_CLIS_TTL_MS = 60_000;

const agyCommand = cachedForMs(resolveAgyCommand, INSTALLED_CLIS_TTL_MS, Date.now);
const installedClis = cachedForMs(
  () =>
    detectInstalledClis((binaryName) =>
      binaryName === AGY_BINARY_NAME ? agyCommand().then(isDefined) : resolveCliBinary(binaryName).then(() => true, () => false),
    ),
  INSTALLED_CLIS_TTL_MS,
  Date.now,
);
const USAGE_TAIL_BYTES = 64 * 1024;

const MODEL_ALIASES: vscode.QuickPickItem[] = CLAUDE_MODELS.map(({ alias, description }) => ({ label: alias, description }));

interface DirectoryPickItem extends vscode.QuickPickItem {
  directory: string | undefined;
}

export function registerCommands(dependencies: CommandDependencies): vscode.Disposable[] {
  const {
    claudeHome,
    sessionIndex,
    liveMonitor,
    registry,
    sessionAnalyzer,
    sessionFocus,
    summaryService,
    sessionViews,
    sessionPreview,
    pinnedSessions,
    shownTitle,
    adoptCliSessions,
    log,
  } = dependencies;

  // Palette commands act on the view the user selected in last.
  let activeSessionView = sessionViews[0];
  const selectionListeners = sessionViews.map((sessionView) =>
    sessionView.onDidChangeSelection(({ selection }) => {
      if (selection.length > 0) {
        activeSessionView = sessionView;
      }
    }),
  );

  // A right-clicked row that is part of a multi-select acts on the whole selection of its own view.
  const selectionHolding = (clickedNode: TreeNode): readonly TreeNode[] =>
    sessionViews.map((sessionView) => sessionView.selection).find((selection) => selection.includes(clickedNode)) ?? [clickedNode];

  const selectedSessionNodes = (clickedNode?: TreeNode): SessionNode[] => {
    const candidateNodes = clickedNode === undefined ? activeSessionView.selection : selectionHolding(clickedNode);
    return candidateNodes.filter((node): node is SessionNode => node.kind === "session");
  };

  // The Session sidebar passes a session ID; the tree passes the clicked node.
  const targetSessions = (clicked?: TreeNode | string): PinnedSession[] =>
    typeof clicked === "string"
      ? [findPinnedSession(clicked)].filter(isDefined)
      : selectedSessionNodes(clicked).map((node) => node.pinned);

  // The palette has no clicked row, so it acts on the focused session. The sidebar's session ID may be an unpinned preview.
  const analyzerTargetIds = (clicked?: TreeNode | string): string[] => {
    if (typeof clicked === "string") {
      return [clicked];
    }
    if (clicked !== undefined) {
      return selectedSessionNodes(clicked).map((node) => node.pinned.sessionId);
    }
    const focusedSessionId = sessionFocus.focusedSessionId();
    return focusedSessionId === undefined ? [] : [focusedSessionId];
  };

  const runAnalyzerCommand = async (clicked: TreeNode | string | undefined, mode: AnalyzerMode): Promise<void> => {
    const sessionIds = analyzerTargetIds(clicked);
    if (sessionIds.length === 0) {
      void vscode.window.showInformationMessage("Overseer: focus a session first.");
      return;
    }
    const progressTitle = mode === "recheck" ? "Rechecking session from scratch" : "Updating session analysis";
    const outcomes = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: progressTitle }, () =>
      Promise.all(sessionIds.map((sessionId) => sessionAnalyzer.analyze(sessionId, mode))),
    );
    showAnalyzerOutcomes(outcomes);
  };

  // Every read is optional: a flag records what it can, since the missing data may be the bug.
  const flagMissedUpdate = async (clicked?: TreeNode | string): Promise<void> => {
    const [sessionId] = analyzerTargetIds(clicked);
    if (sessionId === undefined) {
      void vscode.window.showInformationMessage("Overseer: focus a session first.");
      return;
    }
    const note = await vscode.window.showInputBox({ title: "Flag: This Didn't Update", prompt: "What did you expect to change? (optional)" });
    if (note === undefined) {
      return;
    }
    const title = shownTitle(sessionId);
    const meta = await findSessionMeta(sessionId).catch(() => undefined);
    const [analysis, gate, transcriptBytes, recentUsage] = await Promise.all([
      sessionAnalyzer.analysisFor(sessionId).catch(() => undefined),
      sessionAnalyzer.currentGateDecision(sessionId).catch(() => undefined),
      meta === undefined ? undefined : fs.promises.stat(meta.transcriptFile).then((stats) => stats.size, () => undefined),
      readRecentUsage(claudeHome, sessionId),
    ]);
    const shownStatus = shownSessionStatus(registry, sessionId, analysis?.sessionStatus);
    const record = analyzerFlagRecordOf({
      at: Date.now(),
      sessionId,
      title: title.text,
      note,
      liveStatus: liveMonitor.get(sessionId)?.status,
      shownTitle: title,
      isTitleLocked: registry.isTitleLocked(sessionId),
      status: shownStatus && { name: shownStatus.status.name, reason: shownStatus.status.reason, isDerived: shownStatus.isDerived },
      analysis,
      transcriptBytes,
      gate,
      settings: readAnalyzerGateSettings(),
      models: readAnalyzerModels(),
      recentDecisions: sessionAnalyzer.recentDecisions(sessionId),
      recentUsage,
    });
    const flagsFile = analyzerFlagsFile(claudeHome);
    try {
      await fs.promises.mkdir(path.dirname(flagsFile), { recursive: true });
      await fs.promises.appendFile(flagsFile, flagJsonLine(record));
    } catch (error) {
      log.appendLine(`Can't write the flag to ${flagsFile}: ${String(error)}`);
      void vscode.window.showErrorMessage(`Overseer: can't write the flag to ${tildePath(flagsFile)}. See the Overseer output.`);
      return;
    }
    void vscode.window.showInformationMessage(`Overseer: flagged "${title.text}". Logged to ${tildePath(flagsFile)}.`);
  };

  const cliSessionOf = (sessionId: string): LiveSession | undefined =>
    cliSessionOfRow(sessionId, liveMonitor.get(sessionId), registry.pinnedCliSessions());

  const pinCliRows = async (sessionIds: string[]): Promise<void> => {
    for (const cliSession of sessionIds.map(cliSessionOf).filter(isDefined)) {
      await registry.pinCliSession(cliSession.sessionId, cliSession);
    }
  };

  const withCliFolder = (pinned: PinnedSession): PinnedSession => {
    const cwd = cliSessionOf(pinned.sessionId)?.cwd;
    return cwd === undefined ? pinned : { ...pinned, pending: { cwd, createdAtMs: 0 } };
  };

  // A clicked session offers only its own repos; the palette offers every repo in the tree.
  const pickRepo = async (clicked?: TreeNode | string): Promise<string | undefined> => {
    const clickedSessions = clicked === undefined ? [] : targetSessions(clicked).map(withCliFolder);
    const sourceSessions = clickedSessions.length > 0 ? clickedSessions : pinnedSessions();
    const repos = await resolveRepos(sourceSessions, createGitRootResolver());
    if (repos.length === 0) {
      void vscode.window.showInformationMessage("Overseer: no git repo found for that session.");
      return undefined;
    }
    if (repos.length === 1) {
      return repos[0].root;
    }
    const pickedRepo = await vscode.window.showQuickPick(
      repos.map((repo) => ({ label: repo.name, description: tildePath(repo.root), repo })),
      { placeHolder: "Open which repo in Source Control?" },
    );
    return pickedRepo?.repo.root;
  };

  const findSessionMeta = async (sessionId: string): Promise<SessionMeta | undefined> => {
    const indexedMeta = sessionIndex.currentSessions.find((session) => session.sessionId === sessionId);
    if (indexedMeta) {
      return indexedMeta;
    }
    const refreshedSessions = await sessionIndex.refresh();
    return refreshedSessions.find((session) => session.sessionId === sessionId);
  };

  // A session already running outside this window must not be resumed again: two processes would append to one transcript.
  const openSession = async (meta: SessionMeta): Promise<void> => {
    const openTerminal = findSessionTerminal(meta.sessionId) ?? (await attachHostedSession(meta.sessionId, displayTitle(meta), log));
    if (openTerminal) {
      openTerminal.show();
      return;
    }
    const liveSession = (await liveMonitor.refresh()).get(meta.sessionId);
    if (liveSession === undefined) {
      await registry.pin(meta.sessionId);
      resumeSession(meta, log);
      return;
    }

    const isBackgroundAgent = liveSession.kind === "background" && liveSession.agentId !== undefined;
    const claudePid = liveSession.pid;
    const canLocateClaude = !isBackgroundAgent && claudePid !== undefined && process.platform !== "win32";
    let tmuxPane: TmuxPane | undefined;
    let claudeTty: string | undefined;
    if (canLocateClaude) {
      const pidChain = await readPidChain(claudePid);
      const terminalHere = await findTerminalByPid(pidChain);
      if (terminalHere !== undefined) {
        terminalHere.show();
        return;
      }
      tmuxPane = paneRunningPid(await readTmuxPanes(), pidChain);
      if (tmuxPane === undefined) {
        claudeTty = await readTty(claudePid);
      }
    }

    let runningWhere = `in another terminal (pid ${claudePid ?? "unknown"})`;
    let detail = SWITCH_OR_FORK_DETAIL;
    let choices = [FORK_CHOICE];
    if (isBackgroundAgent) {
      runningWhere = "as a background agent";
      choices = [ATTACH_CHOICE, FORK_CHOICE];
    } else if (tmuxPane !== undefined) {
      runningWhere = `in tmux pane ${tmuxPane.paneId} (pid ${claudePid})`;
      detail = OPEN_PANE_OR_FORK_DETAIL;
      choices = [OPEN_HERE_CHOICE, FORK_CHOICE];
    } else if (claudeTty !== undefined) {
      runningWhere = `in a terminal outside this window (pid ${claudePid}, ${claudeTty})`;
      detail = OTHER_WINDOW_DETAIL;
    }
    const choice = await vscode.window.showWarningMessage(
      `"${displayTitle(meta)}" is already running ${runningWhere}.`,
      { modal: true, detail },
      ...choices,
    );
    if (choice === ATTACH_CHOICE && liveSession.agentId !== undefined) {
      await registry.pin(meta.sessionId);
      attachBackgroundSession(meta, liveSession.agentId, log);
    } else if (choice === OPEN_HERE_CHOICE && tmuxPane !== undefined) {
      await registry.pin(meta.sessionId);
      attachTmuxPane(meta, tmuxPane, log);
    } else if (choice === FORK_CHOICE) {
      const forkSessionId = randomUUID();
      const originalGroupRef = registry.assignments()[meta.sessionId];
      await registry.pin(forkSessionId);
      if (originalGroupRef !== undefined) {
        await registry.assign([forkSessionId], originalGroupRef);
      }
      await sessionAnalyzer.copySession(meta.sessionId, forkSessionId);
      resumeSession(meta, log, forkSessionId);
    }
  };

  // A Codex session stays listed for a while after its program ended, so Overseer remembers the ones it ended itself.
  const cliEndedAtMs = new Map<string, number>();

  const endCliRow = async (pinned: PinnedSession): Promise<boolean> => {
    const isEnded = await endOtherCliSession(pinned.sessionId, pinnedSessionTitle(pinned));
    if (isEnded) {
      cliEndedAtMs.set(pinned.sessionId, Date.now());
    }
    return isEnded;
  };

  // Returns whether Overseer may run the session in a terminal that it could not tie to it.
  const tellIfUntied = (pinned: PinnedSession): boolean => {
    const cliSession = cliSessionOf(pinned.sessionId);
    const mayRunHere = cliSession !== undefined && unpairedLaunchesThatMayRun(cliSession).length > 0;
    if (mayRunHere) {
      void vscode.window.showInformationMessage(
        `Overseer can't tell which of its terminals runs "${pinnedSessionTitle(pinned)}", or whether one does. If you see it in one, end it there.`,
      );
    }
    return mayRunHere;
  };

  const openCliSession = async (sessionId: string, pinned: PinnedSession | undefined): Promise<void> => {
    await adoptCliSessions();
    const title = pinned === undefined ? shownTitle(sessionId).text : pinnedSessionTitle(pinned);
    const shownTerminal = findSessionTerminal(sessionId) ?? (await attachHostedSession(sessionId, title, log));
    const cliSession = cliSessionOf(sessionId);
    if (shownTerminal !== undefined || cliSession === undefined) {
      shownTerminal?.show();
      return;
    }
    const [launchId] = unpairedLaunchesThatMayRun(cliSession);
    if (launchId !== undefined) {
      const choice = await vscode.window.showWarningMessage(
        `"${title}" may be the chat of a session that Overseer already runs.`,
        { modal: true, detail: "Overseer can't tell for sure. Resuming it could run two programs on the same conversation." },
        SHOW_RUNNING_CHOICE,
        RESUME_ANYWAY_CHOICE,
      );
      if (choice === SHOW_RUNNING_CHOICE) {
        (findSessionTerminal(launchId) ?? (await attachHostedSession(launchId, title, log)))?.show();
      }
      if (choice !== RESUME_ANYWAY_CHOICE) {
        return;
      }
    }
    const isAlreadyAsked = launchId !== undefined;
    await (isCodexSession(cliSession) ? openCodexSession(cliSession, title, isAlreadyAsked) : openAgySession(cliSession, title, isAlreadyAsked));
  };

  // A busy Codex session is running in another client, and a second client on one thread could interleave its turns.
  const openCodexSession = async (codexSession: LiveSession, title: string, isAlreadyAsked: boolean): Promise<void> => {
    if (codexSession.status === "busy") {
      void vscode.window.showInformationMessage(`Overseer: "${title}" is mid-turn in another Codex window. Open it once it finishes.`);
      return;
    }
    const { sessionId, lastActivityMs = 0 } = codexSession;
    const wasUsedElsewhere = Date.now() - lastActivityMs < CODEX_OTHER_CLIENT_RECENT_MS && lastActivityMs > (cliEndedAtMs.get(sessionId) ?? 0);
    if (wasUsedElsewhere && !isAlreadyAsked) {
      const choice = await vscode.window.showWarningMessage(
        `"${title}" was used in the last few minutes and may be open in another Codex client.`,
        { modal: true, detail: "Two clients on one session can interleave their turns." },
        RESUME_ANYWAY_CHOICE,
      );
      if (choice !== RESUME_ANYWAY_CHOICE) {
        return;
      }
    }
    sessionPreview.close();
    resumeCodexSession(codexSession, title, log);
  };

  // An Antigravity session is live only while some agy process holds the conversation, so with no terminal here it is open elsewhere.
  const openAgySession = async (agySession: LiveSession, title: string, isAlreadyAsked: boolean): Promise<void> => {
    if (agySession.status === "busy") {
      void vscode.window.showInformationMessage(`Overseer: "${title}" is mid-turn in another Antigravity window. Open it once it finishes.`);
      return;
    }
    if (liveMonitor.get(agySession.sessionId) !== undefined && !isAlreadyAsked) {
      const choice = await vscode.window.showWarningMessage(
        `"${title}" is open in another Antigravity window.`,
        { modal: true, detail: "Switch to it there. Two windows on one conversation can interleave their turns." },
        RESUME_ANYWAY_CHOICE,
      );
      if (choice !== RESUME_ANYWAY_CHOICE) {
        return;
      }
    }
    sessionPreview.close();
    resumeAgySession(agySession, (await agyCommand()) ?? newAgySessionCommand(undefined), title, log);
  };

  const isNonClaudeRowId = (sessionId: string): boolean => isNonClaudeRow(sessionId, cliSessionOf(sessionId));

  const pickDirectory = async (groupDirectories: string[], pickTitle: string): Promise<string | undefined> => {
    const workspaceDirectories = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    const directories = recentFolders([...groupDirectories, ...workspaceDirectories], sessionIndex.currentSessions);
    const directoryItems: DirectoryPickItem[] = directories.map((directory) => ({
      label: path.basename(directory),
      description: tildePath(directory),
      directory,
    }));
    const browseItem: DirectoryPickItem = { label: "$(folder-opened) Browse…", directory: undefined };
    const pickedItem = await vscode.window.showQuickPick([...directoryItems, browseItem], {
      title: pickTitle,
      matchOnDescription: true,
    });
    if (pickedItem === undefined || pickedItem.directory !== undefined) {
      return pickedItem?.directory;
    }
    const browsedFolders = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false });
    return browsedFolders?.[0]?.fsPath;
  };

  const suspendSessionsAfterAsking = async (pinnedSessions: PinnedSession[], otherCliSessions: PinnedSession[] = []): Promise<void> => {
    const runningSessions = withoutNonClaudeSessions(runningSessionsHere(pinnedSessions), isNonClaudeRowId);
    const isConfirmed = await confirmStopBusySessions(
      busySessions([...runningSessions, ...otherCliSessions], liveMonitor),
      SUSPEND_ANYWAY_CHOICE,
      "Suspending stops that work. The conversation up to now is kept and resumes later.",
    );
    if (isConfirmed) {
      await pinCliRows(otherCliSessions.map(({ sessionId }) => sessionId));
      await Promise.all([suspendSessions(runningSessions), ...otherCliSessions.map(endCliRow)]);
    }
  };

  const renameSession = async (pinned: PinnedSession): Promise<void> => {
    const currentTitle = pinnedSessionTitle(pinned);
    const renamePrompt = pinned.terminal === undefined ? "Rename session" : "Rename terminal";
    const newName = (await vscode.window.showInputBox({ prompt: renamePrompt, value: currentTitle }))?.trim();
    if (!newName || newName === currentTitle) {
      return;
    }
    await applyName(pinned, newName);
  };

  // A name the user types locks the title, so the analyzer never replaces it.
  const applyName = async (pinned: PinnedSession, newName: string): Promise<void> => {
    await registry.setLabel(pinned.sessionId, newName);
    await registry.setTitleLocked(pinned.sessionId, true);
    const terminal = findSessionTerminal(pinned.sessionId) ?? (await attachHostedSession(pinned.sessionId, newName, log));
    const keyboard = sessionKeyboard(pinned.sessionId);
    if (terminal === undefined || keyboard === undefined) {
      return;
    }
    terminal.show();
    await vscode.commands.executeCommand("workbench.action.terminal.renameWithArg", { name: newName });
    if (pinned.terminal !== undefined || isNonClaudeRowId(pinned.sessionId)) {
      return;
    }
    if (liveMonitor.get(pinned.sessionId)?.status === "busy") {
      void vscode.window.showInformationMessage(
        "Overseer: renamed the row and the tab. Claude is mid-task, so run /rename yourself once it finishes to update its own title.",
      );
      return;
    }
    await sendSlashCommand(keyboard, `/rename ${newName.replace(/[\r\n]+/g, " ")}`);
  };

  // Busy sessions are skipped because Claude drops input typed while it works.
  const sendToIdleSessions = async (sessions: PinnedSession[], slashCommand: string): Promise<void> => {
    const idleSessions = withoutNonClaudeSessions(sessions, isNonClaudeRowId)
      .filter((pinned) => pinned.terminal === undefined)
      .filter((pinned) => liveMonitor.get(pinned.sessionId)?.status !== "busy")
      .filter((pinned) => isSessionRunningHere(pinned.sessionId));
    if (idleSessions.length === 1) {
      const [{ sessionId }] = idleSessions;
      const terminal = findSessionTerminal(sessionId) ?? (await attachHostedSession(sessionId, pinnedSessionTitle(idleSessions[0]), log));
      terminal?.show();
    }
    const keyboards = idleSessions.map((pinned) => sessionKeyboard(pinned.sessionId)).filter(isDefined);
    await Promise.all(keyboards.map((keyboard) => sendSlashCommand(keyboard, slashCommand)));
  };

  const pickModel = async (): Promise<string | undefined> => {
    const pickedModel = await vscode.window.showQuickPick(MODEL_ALIASES, { placeHolder: "Switch the session's model" });
    return pickedModel?.label;
  };

  // Returns the prompt ready to send, or undefined when the user backs out of the picker or any question.
  const pickSessionPrompt = async (): Promise<string | undefined> => {
    const commands = parseSessionCommands(vscode.workspace.getConfiguration("overseer").get<unknown>("sessionCommands"));
    if (commands.length === 0) {
      void vscode.window.showInformationMessage("Overseer: no commands set up yet. Add some to overseer.sessionCommands.");
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      commands.map((command) => ({ label: command.name, detail: command.prompt, command })),
      { placeHolder: "Send a command to the session", matchOnDetail: true },
    );
    if (picked === undefined) {
      return undefined;
    }
    const valuesByParameter: Record<string, string> = {};
    for (const parameterName of promptParameters(picked.command.prompt)) {
      const value = await vscode.window.showInputBox({ title: picked.command.name, prompt: parameterName });
      if (value === undefined) {
        return undefined;
      }
      valuesByParameter[parameterName] = value;
    }
    return fillPrompt(picked.command.prompt, valuesByParameter);
  };

  // A click runs before the tree's selection updates, so look the session up by id, not in the selection.
  const findPinnedSession = (sessionId: string): PinnedSession | undefined =>
    pinnedSessions().find((pinned) => pinned.sessionId === sessionId);

  const rowTitle = (sessionId: string): string => {
    const pinned = findPinnedSession(sessionId);
    return pinned === undefined ? shownTitle(sessionId).text : pinnedSessionTitle(pinned);
  };

  const openTerminalSession = async (pinned: PinnedSession): Promise<void> => {
    if (pinned.terminal === undefined) {
      return;
    }
    const openTerminal = findSessionTerminal(pinned.sessionId);
    if (openTerminal !== undefined) {
      openTerminal.show();
      return;
    }
    const terminal = openShellTerminal(pinned.sessionId, pinnedSessionTitle(pinned), pinned.terminal.cwd, log);
    await registry.setTerminalShellPid(pinned.sessionId, await terminal?.processId);
  };

  let lastClick: { sessionId: string; atMs: number } | undefined;

  const renameGroup = async (groupNode: GroupNode): Promise<void> => {
    const group = groupNode.group;
    const newName = await vscode.window.showInputBox({ prompt: "Rename group", value: group.label });
    if (!newName || newName === group.label) {
      return;
    }
    await registry.renameGroup(group.ref.slice("user:".length), newName);
  };

  return [
    ...selectionListeners,
    vscode.commands.registerCommand("overseer.allSessions", async () => {
      const pickedSession = await pickSession(sessionIndex, liveMonitor, registry);
      if (pickedSession) {
        await openSession(pickedSession);
      }
    }),
    vscode.commands.registerCommand("overseer.openSessionById", async (sessionId: string) => {
      const meta = await findSessionMeta(sessionId);
      if (meta === undefined) {
        void vscode.window.showErrorMessage(`Overseer: no transcript found for session ${sessionId}.`);
        return;
      }
      await openSession(meta);
    }),
    vscode.commands.registerCommand("overseer.addExistingToGroup", async (clickedNode?: TreeNode) => {
      if (clickedNode?.kind !== "group") {
        return;
      }
      const pickedSession = await pickSession(sessionIndex, liveMonitor, registry);
      if (pickedSession === undefined) {
        return;
      }
      if (clickedNode.group.kind !== "ungrouped") {
        await registry.assign([pickedSession.sessionId], clickedNode.group.ref);
      }
      await registry.pin(pickedSession.sessionId);
      await openSession(pickedSession);
    }),
    vscode.commands.registerCommand("overseer.refreshIndex", async () => {
      await Promise.all([sessionIndex.refresh(), liveMonitor.refresh()]);
    }),
    vscode.commands.registerCommand("overseer.sortTerminalTabs", async () => {
      const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
      const terminalToRefocus = activeTab?.input instanceof vscode.TabInputTerminal ? vscode.window.activeTerminal : undefined;
      // Tab inputs carry no terminal handle, so each terminal is shown to learn its group and make it the editor that moves.
      const positions = new TerminalTabPositions<vscode.ViewColumn>();
      for (const pinned of pinnedSessions()) {
        const terminal = findSessionTerminal(pinned.sessionId);
        if (terminal === undefined) {
          continue;
        }
        terminal.show(false);
        const activeTabGroup = vscode.window.tabGroups.activeTabGroup;
        const isEditorTerminal = activeTabGroup.activeTab?.input instanceof vscode.TabInputTerminal;
        if (!isEditorTerminal) {
          continue;
        }
        const position = positions.next(activeTabGroup.viewColumn);
        await vscode.commands.executeCommand("moveActiveEditor", { to: "position", by: "tab", value: position });
      }
      terminalToRefocus?.show(false);
    }),
    vscode.commands.registerCommand("overseer.focusSession", async (sessionId: string) => {
      const terminal = findSessionTerminal(sessionId) ?? (await attachHostedSession(sessionId, rowTitle(sessionId), log));
      terminal?.show();
    }),
    vscode.commands.registerCommand("overseer.resumeSession", async (clickedNode?: TreeNode) => {
      for (const sessionNode of selectedSessionNodes(clickedNode)) {
        if (sessionNode.pinned.terminal !== undefined) {
          await openTerminalSession(sessionNode.pinned);
          continue;
        }
        const sessionId = sessionNode.pinned.sessionId;
        if (cliSessionOf(sessionId) !== undefined) {
          await openCliSession(sessionId, sessionNode.pinned);
          continue;
        }
        const meta = sessionNode.pinned.meta ?? (await findSessionMeta(sessionId));
        if (meta === undefined) {
          void vscode.window.showErrorMessage(`Overseer: no transcript found for session ${sessionId}.`);
          continue;
        }
        await openSession(meta);
      }
    }),
    vscode.commands.registerCommand("overseer.unpinSession", async (clickedNode?: TreeNode) => {
      for (const sessionNode of selectedSessionNodes(clickedNode)) {
        const { sessionId } = sessionNode.pinned;
        await (cliSessionOf(sessionId) === undefined ? registry.unpin(sessionId) : registry.hideCliSession(sessionId));
      }
    }),
    // The transcript stays on disk, so a killed session can still be resumed from All Sessions.
    vscode.commands.registerCommand("overseer.killSession", async (clickedNode?: TreeNode) => {
      const liveSessions = await liveMonitor.refresh();
      for (const sessionNode of selectedSessionNodes(clickedNode)) {
        const sessionId = sessionNode.pinned.sessionId;
        const title = pinnedSessionTitle(sessionNode.pinned);
        if (cliSessionOf(sessionId) !== undefined) {
          await adoptCliSessions();
          if (await endCliRow(sessionNode.pinned)) {
            await registry.hideCliSession(sessionId);
          } else if (!isSessionRunningHere(sessionId) && !tellIfUntied(sessionNode.pinned)) {
            void vscode.window.showInformationMessage(`Overseer doesn't run "${title}", so end it where it runs.`);
          }
          continue;
        }
        const isKilled = await killSession(sessionId, title, async () => {
          const terminal = findSessionTerminal(sessionId);
          const liveSession = liveSessions.get(sessionId);
          if (terminal !== undefined) {
            terminal.dispose();
          } else if (liveSession?.pid !== undefined && liveSession.kind !== "background") {
            const result = await endClaudeProcess(claudeHome, liveSession.pid, sessionId);
            log.appendLine(`Claude process ${liveSession.pid}: ${result}`);
            return showIfStillRunning(title, result);
          }
          return true;
        });
        if (isKilled) {
          await registry.unpin(sessionId);
        }
      }
    }),
    // The row stays, now closed, so Open Terminal can start the shell again.
    vscode.commands.registerCommand("overseer.killTerminal", (clickedNode?: TreeNode) => {
      for (const sessionNode of selectedSessionNodes(clickedNode)) {
        findSessionTerminal(sessionNode.pinned.sessionId)?.dispose();
      }
    }),
    // A user group moves as a whole. Ungrouped only moves its sessions.
    vscode.commands.registerCommand("overseer.moveToWorkspace", async (clickedNode?: TreeNode) => {
      const groupNode = clickedNode?.kind === "group" ? clickedNode : undefined;
      const sessionIds =
        groupNode === undefined
          ? selectedSessionNodes(clickedNode).map((node) => node.pinned.sessionId)
          : groupNode.group.sessions.map((pinned) => pinned.sessionId);
      if (groupNode === undefined && sessionIds.length === 0) {
        return;
      }
      const targetWorkspaceId = await pickTargetWorkspace(registry);
      if (targetWorkspaceId === undefined) {
        return;
      }
      await pinCliRows(sessionIds);
      if (groupNode?.group.kind === "user") {
        await registry.moveGroupToWorkspace(groupNode.group.ref.slice("user:".length), targetWorkspaceId);
      }
      await registry.moveToWorkspace(sessionIds, targetWorkspaceId);
    }),
    vscode.commands.registerCommand("overseer.newGroup", async () => {
      const groupName = await vscode.window.showInputBox({ prompt: "New group name", placeHolder: "PROJ-2567 login timeout" });
      if (groupName) {
        await registry.createGroup(groupName, randomUUID());
      }
    }),
    vscode.commands.registerCommand("overseer.renameGroup", async (clickedNode?: TreeNode) => {
      const groupNode = clickedNode ?? activeSessionView.selection[0];
      if (groupNode?.kind === "group" && groupNode.group.kind === "user") {
        await renameGroup(groupNode);
      }
    }),
    vscode.commands.registerCommand("overseer.deleteGroup", async (clickedNode?: TreeNode) => {
      const groupNode = clickedNode ?? activeSessionView.selection[0];
      if (groupNode?.kind === "group" && groupNode.group.kind === "user") {
        await registry.deleteGroup(groupNode.group.ref.slice("user:".length));
      }
    }),
    vscode.commands.registerCommand("overseer.rename", async () => {
      const selectedNode = activeSessionView.selection[0];
      if (selectedNode?.kind === "session") {
        await renameSession(selectedNode.pinned);
      } else if (selectedNode?.kind === "group" && selectedNode.group.kind === "user") {
        await renameGroup(selectedNode);
      }
    }),
    vscode.commands.registerCommand("overseer.renameSession", async (clicked?: TreeNode | string) => {
      const pinned = targetSessions(clicked)[0];
      if (pinned) {
        await renameSession(pinned);
      }
    }),
    // /clear forks a new session. The row keeps the old name unless the user types another one; a moved label stays for grouping.
    vscode.commands.registerCommand("overseer.nameClearedSession", async (sessionId: string, previousTitle: string) => {
      const enteredName = (await vscode.window.showInputBox({ prompt: "Change session name?", value: previousTitle }))?.trim();
      if (registry.labels()[sessionId] === undefined) {
        await registry.setLabel(sessionId, previousTitle);
      }
      const pinned = findPinnedSession(sessionId);
      if (pinned && enteredName && enteredName !== previousTitle) {
        await applyName(pinned, enteredName);
      }
    }),
    vscode.commands.registerCommand("overseer.unlockTitle", async (clicked?: TreeNode | string) => {
      for (const sessionId of analyzerTargetIds(clicked)) {
        await registry.setTitleLocked(sessionId, false);
      }
    }),
    vscode.commands.registerCommand("overseer.renameTerminal", async (clickedNode?: TreeNode) => {
      const sessionNode = selectedSessionNodes(clickedNode)[0];
      if (sessionNode) {
        await renameSession(sessionNode.pinned);
      }
    }),
    // Tree items have no double-click event, so two clicks on the same session in quick succession count as one.
    vscode.commands.registerCommand("overseer.clickSession", async (sessionId: string) => {
      const nowMs = Date.now();
      const isDoubleClick = lastClick?.sessionId === sessionId && nowMs - lastClick.atMs < DOUBLE_CLICK_WINDOW_MS;
      lastClick = isDoubleClick ? undefined : { sessionId, atMs: nowMs };
      const pinned = findPinnedSession(sessionId);
      if (isDoubleClick && pinned) {
        await renameSession(pinned);
        return;
      }
      const sessionTerminal = findSessionTerminal(sessionId) ?? (await attachHostedSession(sessionId, rowTitle(sessionId), log));
      if (sessionTerminal !== undefined) {
        sessionPreview.close();
        sessionTerminal.show();
        return;
      }
      if (cliSessionOf(sessionId) !== undefined) {
        await openCliSession(sessionId, pinned);
        return;
      }
      if (pinned !== undefined && pinned.terminal === undefined && pinned.pending === undefined) {
        sessionPreview.show(sessionId);
      }
    }),
    vscode.commands.registerCommand("overseer.newSession", async (clickedNode?: TreeNode) => {
      const pendingInstalledClis = installedClis();
      const groupDirectories =
        clickedNode?.kind === "group" ? clickedNode.group.sessions.map(sessionDirectory).filter(isDefined) : [];
      const startDirectory = await pickDirectory(groupDirectories, "New session: where should it start?");
      if (startDirectory === undefined) {
        return;
      }
      const sessionAi = await pickSessionAi(await pendingInstalledClis, startDirectory);
      if (sessionAi === undefined) {
        return;
      }
      const sessionName = (
        await vscode.window.showInputBox({
          title: `New ${sessionAiName(sessionAi)} session in ${tildePath(startDirectory)}`,
          prompt: "Name (optional). A ticket key like PROJ-2567 files it under that ticket.",
        })
      )?.trim();
      if (sessionName === undefined) {
        return;
      }
      const groupRef = clickedNode?.kind === "group" && clickedNode.group.kind !== "ungrouped" ? clickedNode.group.ref : undefined;
      if (sessionAi === "codex") {
        startNewCodexSession(startDirectory, groupRef, sessionName === "" ? undefined : sessionName, log);
        return;
      }
      if (sessionAi === "antigravity") {
        startNewAgySession(
          (await agyCommand()) ?? newAgySessionCommand(undefined),
          startDirectory,
          groupRef,
          sessionName === "" ? undefined : sessionName,
          log,
        );
        return;
      }
      const sessionId = randomUUID();
      await registry.addPendingSession(sessionId, { cwd: startDirectory, createdAtMs: Date.now() });
      if (sessionName !== "") {
        await registry.setLabel(sessionId, sessionName);
      }
      // Ungrouped stays implicit so a ticket key in the name still files the session under that ticket.
      if (clickedNode?.kind === "group" && clickedNode.group.kind !== "ungrouped") {
        await registry.assign([sessionId], clickedNode.group.ref);
      }
      await registry.pin(sessionId);
      startNewSession(sessionId, sessionName === "" ? undefined : sessionName, startDirectory, log);
    }),
    vscode.commands.registerCommand("overseer.jira.startSession", async (ticket?: TicketStartFields) => {
      if (ticket?.key === undefined) {
        return;
      }
      const startDirectory = await pickDirectory([], `Start work on ${ticket.key}: where should it start?`);
      if (startDirectory === undefined) {
        return;
      }
      const sessionName = ticketSessionName(ticket.key, ticket.summary);
      const sessionId = randomUUID();
      await registry.addPendingSession(sessionId, { cwd: startDirectory, createdAtMs: Date.now() });
      await registry.setLabel(sessionId, sessionName);
      await registry.pin(sessionId);
      startNewSession(sessionId, sessionName, startDirectory, log, ticketStartPrompt(ticket.key, ticket.summary, ticket.url));
    }),
    vscode.commands.registerCommand("overseer.newTerminal", async (clickedNode?: TreeNode) => {
      const groupDirectories =
        clickedNode?.kind === "group" ? clickedNode.group.sessions.map(sessionDirectory).filter(isDefined) : [];
      const startDirectory = await pickDirectory(groupDirectories, "New terminal: where should it open?");
      if (startDirectory === undefined) {
        return;
      }
      const terminalName = (
        await vscode.window.showInputBox({
          title: `New terminal in ${tildePath(startDirectory)}`,
          prompt: "Name (optional). A ticket key like PROJ-2567 files it under that ticket.",
        })
      )?.trim();
      if (terminalName === undefined) {
        return;
      }
      const sessionId = randomUUID();
      await registry.addTerminalSession(sessionId, { cwd: startDirectory, createdAtMs: Date.now() });
      if (terminalName !== "") {
        await registry.setLabel(sessionId, terminalName);
      }
      if (clickedNode?.kind === "group" && clickedNode.group.kind !== "ungrouped") {
        await registry.assign([sessionId], clickedNode.group.ref);
      }
      await registry.pin(sessionId);
      const terminal = openShellTerminal(sessionId, terminalName === "" ? "Terminal" : terminalName, startDirectory, log);
      await registry.setTerminalShellPid(sessionId, await terminal?.processId);
    }),
    vscode.commands.registerCommand("overseer.openTerminal", async (clickedNode?: TreeNode) => {
      for (const sessionNode of selectedSessionNodes(clickedNode)) {
        await openTerminalSession(sessionNode.pinned);
      }
    }),
    vscode.commands.registerCommand("overseer.suspendSession", async (clicked?: TreeNode | string) => {
      const sessions = targetSessions(clicked);
      const cliSessions = sessions.filter(({ sessionId }) => cliSessionOf(sessionId) !== undefined);
      if (cliSessions.length > 0) {
        await adoptCliSessions();
      }
      const otherCliSessions = runningSessionsHere(cliSessions);
      cliSessions.filter((pinned) => !otherCliSessions.includes(pinned)).forEach(tellIfUntied);
      await suspendSessionsAfterAsking(sessions, otherCliSessions);
    }),
    vscode.commands.registerCommand("overseer.compactSession", (clicked?: TreeNode | string) =>
      sendToIdleSessions(targetSessions(clicked), "/compact"),
    ),
    vscode.commands.registerCommand("overseer.clearSession", (clicked?: TreeNode | string) =>
      sendToIdleSessions(targetSessions(clicked), "/clear"),
    ),
    vscode.commands.registerCommand("overseer.costSession", (clicked?: TreeNode | string) =>
      sendToIdleSessions(targetSessions(clicked), "/cost"),
    ),
    vscode.commands.registerCommand("overseer.switchModel", async (clicked?: TreeNode | string) => {
      const sessions = targetSessions(clicked);
      const modelAlias = await pickModel();
      if (modelAlias !== undefined) {
        await sendToIdleSessions(sessions, `/model ${modelAlias}`);
      }
    }),
    vscode.commands.registerCommand("overseer.runSessionCommand", async (clicked?: TreeNode | string) => {
      const sessions = targetSessions(clicked);
      const prompt = await pickSessionPrompt();
      if (prompt !== undefined) {
        await sendToIdleSessions(sessions, prompt);
      }
    }),
    // The hover link passes a session ID; the context menu passes the clicked node.
    vscode.commands.registerCommand("overseer.summarizeSession", async (clicked?: TreeNode | string) => {
      if (typeof clicked === "string") {
        const hoveredMeta = await findSessionMeta(clicked);
        if (hoveredMeta !== undefined) {
          await summaryService.summarize(hoveredMeta);
        }
        return;
      }
      const sessionMetas = selectedSessionNodes(clicked)
        .map((node) => node.pinned.meta)
        .filter(isDefined);
      await Promise.all(sessionMetas.map((meta) => summaryService.summarize(meta)));
    }),
    vscode.commands.registerCommand("overseer.analyzeSession", (clicked?: TreeNode | string) => runAnalyzerCommand(clicked, "diff")),
    vscode.commands.registerCommand("overseer.recheckSession", (clicked?: TreeNode | string) => runAnalyzerCommand(clicked, "recheck")),
    vscode.commands.registerCommand("overseer.flagMissedUpdate", (clicked?: TreeNode | string) => flagMissedUpdate(clicked)),
    // The Repos view passes a repo row, the context menu the clicked session, and the Session sidebar a session ID.
    vscode.commands.registerCommand("overseer.openRepoInScm", async (clicked?: TreeNode | RepoTreeNode | string) => {
      if (typeof clicked === "object" && (clicked.kind === "repo" || clicked.kind === "commit")) {
        await openRepoInSourceControl(clicked.kind === "repo" ? clicked.repo.root : clicked.repoRoot, log);
        return;
      }
      const repoRoot = await pickRepo(clicked);
      if (repoRoot !== undefined) {
        await openRepoInSourceControl(repoRoot, log);
      }
    }),
    vscode.commands.registerCommand("overseer.setSessionStatus", async (clicked?: TreeNode | string) => {
      const sessionIds = targetSessions(clicked).map((pinned) => pinned.sessionId);
      if (sessionIds.length === 0) {
        return;
      }
      const statusIdBySession = registry.sessionStatusIds();
      const pickedStatusId = await pickSessionStatus(new Set(sessionIds.map((sessionId) => statusIdBySession[sessionId])));
      if (pickedStatusId === null) {
        return;
      }
      const pickedStatus = configuredStatuses().find((status) => status.id === pickedStatusId);
      if (pickedStatus?.asksReason !== true) {
        await registry.setSessionStatus(sessionIds, pickedStatusId);
        return;
      }
      const currentReason = sessionIds.length === 1 ? registry.sessionStatusReasons()[sessionIds[0]] : undefined;
      const reason = await askStatusReason(pickedStatus, currentReason);
      if (reason !== undefined) {
        await registry.setSessionStatus(sessionIds, pickedStatusId, reason.trim());
      }
    }),
    vscode.commands.registerCommand("overseer.suspendGroup", async (clickedNode?: TreeNode) => {
      const groupNode = clickedNode ?? activeSessionView.selection[0];
      if (groupNode?.kind === "group") {
        await suspendSessionsAfterAsking(groupNode.group.sessions);
      }
    }),
  ];
}

export async function openRepoInSourceControl(repoRoot: string, log: vscode.OutputChannel): Promise<void> {
  try {
    await vscode.commands.executeCommand("git.openRepository", repoRoot);
    await vscode.commands.executeCommand("workbench.view.scm");
  } catch (error) {
    log.appendLine(`Can't open ${repoRoot} in Source Control: ${String(error)}`);
    void vscode.window.showErrorMessage(`Overseer: can't open ${tildePath(repoRoot)} in Source Control. Is the Git extension on?`);
  }
}

async function pickSessionAi(installed: InstalledClis, startDirectory: string): Promise<SessionAi | undefined> {
  const choice = aiChoice(installed);
  if (choice.kind === "auto") {
    return choice.ai;
  }
  const picked = await vscode.window.showQuickPick(choice.items, { title: `New session in ${tildePath(startDirectory)}`, placeHolder: "AI" });
  return picked?.ai;
}

function showAnalyzerOutcomes(outcomes: AnalyzerPassOutcome[]): void {
  const failedOutcomes = outcomes.filter((outcome) => outcome.kind === "failed");
  const failedCount = failedOutcomes.length;
  if (outcomes.length === 1 && failedCount === 1) {
    void vscode.window.showWarningMessage(`Overseer: analysis failed, ${failedOutcomes[0].detail}. See the Overseer output.`);
    return;
  }
  if (failedCount > 0) {
    void vscode.window.showWarningMessage(`Overseer: ${failedCount} analysis pass${failedCount === 1 ? "" : "es"} failed. See the Overseer output.`);
    return;
  }
  const skippedOutcomes = outcomes.filter((outcome) => outcome.kind === "skipped");
  if (outcomes.length === 1 && skippedOutcomes.length === 1) {
    void vscode.window.showInformationMessage(`Overseer: analysis skipped, ${skippedOutcomes[0].detail}.`);
  }
}

// Only the file's tail is read, so a long usage log costs the same as a short one.
async function readRecentUsage(claudeHome: string, sessionId: string): Promise<AnalyzerUsageRecord[] | undefined> {
  try {
    const usageFile = await fs.promises.open(analyzerUsageFile(claudeHome), "r");
    try {
      const { size } = await usageFile.stat();
      const startOffset = Math.max(0, size - USAGE_TAIL_BYTES);
      const tail = Buffer.alloc(size - startOffset);
      await usageFile.read(tail, 0, tail.length, startOffset);
      return recentUsageOf(tail.toString("utf8"), sessionId);
    } finally {
      await usageFile.close();
    }
  } catch {
    return undefined;
  }
}

function isDefined<Value>(value: Value | undefined): value is Value {
  return value !== undefined;
}

// Returns true when the session no longer runs.
function showIfStillRunning(title: string, result: EndResult): boolean {
  if (result === "ended" || result === "gone") {
    return true;
  }
  const reason = result === "unproven" ? "Overseer can't tell which process is this session's" : "Windows or Claude didn't let Overseer end it";
  void vscode.window.showErrorMessage(`Overseer: "${title}" may still be running. ${reason}, so end it in its own terminal.`);
  return false;
}
