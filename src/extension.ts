import * as vscode from "vscode";
import { AnalyzerTrigger } from "./analyzerTrigger";
import { BackgroundWorkMonitor } from "./backgroundWorkMonitor";
import { CLOSE_OUT_REASON, closeOutsToApply } from "./closeOut";
import { registerCommands } from "./commands";
import { CommsMonitor, defaultInboxDir, registerCommsHookCommands } from "./commsMonitor";
import { CompactMonitor, registerCompactHookCommands } from "./compactMonitor";
import { registerConnectNotifications } from "./connectNotifications";
import { CONNECT_PANEL_VIEW_ID, ConnectPanelProvider } from "./connectPanel";
import { ConversationPanels } from "./conversationPanel";
import { PinnedSession, SessionSection } from "./grouping";
import { displayTitle, SessionMeta } from "./indexer";
import { LiveSessionMonitor } from "./liveSessions";
import { liveTransitions } from "./liveTransitions";
import { nextReadyIds, readyIdsAfterFocus } from "./readyState";
import { defaultClaudeHome } from "./paths";
import { defaultCodexHome } from "./codexSessions";
import { isProcessAlive } from "./processTable";
import { Registry } from "./registry";
import { withUnorderedIdsFirst } from "./reorder";
import { SessionIndex } from "./sessionIndex";
import { JIRA_PANEL_VIEW_ID, JiraPanelProvider, registerJiraPanelCommands } from "./jiraPanel";
import { JiraService } from "./jiraService";
import { LinkStatusService } from "./linkStatusService";
import { SessionAnalyzer } from "./sessionAnalyzer";
import { SessionLinkService } from "./sessionLinks";
import { SessionSummaryService } from "./sessionSummaries";
import { StoredStatusCache } from "./statusCache";
import { registerSettingsCommands } from "./settingsCommands";
import { readMainFolders } from "./mainFolders";
import { recentFolders } from "./recentFolders";
import { parseSessionCommands } from "./sessionCommands";
import { SettingsPanel } from "./settingsPanel";
import { jiraProjectRefresher, registerStatusCommands } from "./statusCommands";
import { StatusConfig } from "./statusConfig";
import {
  AdoptedCliLaunch,
  adoptCliTerminals,
  followAdoptedLaunches,
  cliNameOfRow,
  isSessionRunningHere,
  matchTerminalsToSessions,
  checkTabsAndHost,
  nextCliAdoptionRetryMs,
  sessionIdOfTerminal,
  useCliAdoptionStore,
} from "./terminals";
import { defaultAgyHome } from "./agySessions";
import { cliSessionOfRow, isNonClaudeSession } from "./cliSessions";
import { hostDir, usualHostDir } from "../host/src/hostEndpoint";
import { onDidChangeHostedSessions, refreshHostedSessions } from "./hostedSessions";
import { addRowsForHostedSessions } from "./hostedSessionRows";
import { sidebarSnapshot } from "./sidebarSnapshot";
import { SnapshotPublisher } from "./snapshotPublisher";
import { FrontTabPublisher } from "./frontTabPublisher";
import { GroupEdit } from "../host/src/protocol";
import { applyGroupEdits } from "./phoneGroupEdits";
import { TakeOverWatcher } from "./takeOverWatcher";
import { createGitRootResolver } from "./gitRoots";
import { registerRepoCommands } from "./repoCommands";
import { HostLifecycle } from "./hostLifecycle";
import { startTaskNameFor } from "./hostStartTask";
import { MobileSwitch } from "./mobileSwitch";
import { RepoService } from "./repoService";
import { resolveRepos } from "./repoSet";
import { COMMIT_DOCUMENT_SCHEME, CommitDocumentProvider, RepoRowDecorations, RepoTreeProvider } from "./repoTree";
import { CommitAuthorship, indexCommitAuthorship } from "./gitStatus";
import { registerHandoffCommands } from "./handoffCommands";
import { HistoryPanel } from "./historyPanel";
import { SessionFocusTracker } from "./sessionFocus";
import { SessionPreview } from "./sessionPreview";
import { SESSION_PANEL_VIEW_ID, SessionPanelProvider } from "./sessionPanel";
import { CORE_PANEL_VIEW_ID, CorePanelProvider } from "./corePanel";
import { DRAGON_PANEL_VIEW_ID, DragonPanelProvider } from "./dragonPanel";
import { OFFICE_PANEL_VIEW_ID, OfficeBridge } from "./officeBridge";
import { registerOfficeCommands } from "./officeCommands";
import { PortraitIcons } from "./portraitIcons";
import { registerSceneEventCommands, SceneEventDirector } from "./sceneEvents";
import { registerTabSpotlightSync } from "./tabSpotlightSync";
import { SessionTreeProvider } from "./tree";
import { UsageMonitor } from "./usageMonitor";
import { USAGE_PANEL_VIEW_ID, UsagePanelProvider } from "./usagePanel";
import { UsageReader } from "./usageReader";
import { ShownSessionTitle, shownSessionTitle } from "./sessionTitle";
import { doneStatusOf } from "./sessionStatuses";
import { configuredStatuses, SessionStatusDecorations, sessionStatusFor } from "./sessionStatusView";
import { registerWhereAreWeCommands } from "./whereAreWeCommands";
import { registerWorkspaceCommands } from "./workspaceCommands";

const INDEX_REFRESH_INTERVAL_MS = 60_000;
const ENDED_TERMINAL_CHECK_INTERVAL_MS = 5_000;
// A timer can fire a moment early, and pairing on time alone needs the window fully passed.
const CLI_ADOPTION_RETRY_SLACK_MS = 1_000;

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Overseer");
  const configuredClaudeHome = vscode.workspace.getConfiguration("overseer").get<string>("claudeHome");
  const claudeHome = configuredClaudeHome || defaultClaudeHome();
  const sessionIndex = new SessionIndex(claudeHome, context.globalStorageUri.fsPath, log);
  useCliAdoptionStore(context.workspaceState);
  const liveMonitor = new LiveSessionMonitor(claudeHome, defaultCodexHome(), defaultAgyHome(), log);
  const usageMonitor = new UsageMonitor(new UsageReader({ claudeHome, codexHome: defaultCodexHome() }), log);
  const usagePanelProvider = new UsagePanelProvider(context.extensionUri, usageMonitor);
  const registry = new Registry(context.globalState);
  const findIndexedSession = (sessionId: string) =>
    sessionIndex.currentSessions.find((session) => session.sessionId === sessionId);
  const linkService = new SessionLinkService(context.globalStorageUri.fsPath, log);
  const statusConfig = new StatusConfig(context.globalState);
  const jiraService = new JiraService(log);
  const linkStatusService = new LinkStatusService(log, jiraService, statusConfig, new StoredStatusCache(context.globalState));
  const summaryService = new SessionSummaryService(context.globalStorageUri.fsPath, log);
  const titleOf = (titledSessionId: string): ShownSessionTitle => shownTitleOf(titledSessionId, registry, sessionAnalyzer, findIndexedSession);
  const sessionTitle = (titledSessionId: string): string => titleOf(titledSessionId).text;
  const sessionAnalyzer: SessionAnalyzer = new SessionAnalyzer({
    claudeHome,
    registry,
    linkService,
    linkStatusService,
    findSessionMeta: findIndexedSession,
    sessionTitle,
    log,
  });
  const analyzerTrigger = new AnalyzerTrigger({ liveMonitor, analyzer: sessionAnalyzer, findSessionMeta: findIndexedSession, log });
  const compactMonitor = new CompactMonitor(claudeHome, log);
  const commsMonitor = new CommsMonitor(claudeHome, defaultInboxDir(), liveMonitor, context.globalState, log);
  const namedSessionTitle = (titledSessionId: string): string | undefined => {
    const shownTitle = sessionTitle(titledSessionId);
    return shownTitle === titledSessionId ? undefined : shownTitle;
  };
  const connectPanelProvider = new ConnectPanelProvider(context.extensionUri, claudeHome, commsMonitor, liveMonitor, namedSessionTitle);
  const backgroundWork = new BackgroundWorkMonitor({ claudeHome, liveMonitor, findSessionMeta: findIndexedSession, log });
  // The Office bridge comes later (it needs the session focus); the portraits only reach it when they draw.
  let officeBridge: OfficeBridge | undefined;
  const officeConnection = new vscode.EventEmitter<void>();
  const portraitIcons = new PortraitIcons(context.extension, {
    get api() {
      return officeBridge?.api;
    },
    onDidChangeConnection: officeConnection.event,
  });
  const createSectionTree = (section: SessionSection, viewId: string) => {
    const provider = new SessionTreeProvider(
      section, sessionIndex, liveMonitor, registry, compactMonitor, () => sessionAnalyzer.analyzerTitles(), portraitIcons,
      (sessionId) => backgroundWork.tasksFor(sessionId),
    );
    const view = vscode.window.createTreeView(viewId, {
      treeDataProvider: provider,
      dragAndDropController: provider,
      canSelectMany: true,
      showCollapseAll: true,
    });
    view.onDidExpandElement(({ element }) => void provider.saveExpansion(element, true));
    view.onDidCollapseElement(({ element }) => void provider.saveExpansion(element, false));
    return { provider, view };
  };
  const { provider: treeProvider, view: treeView } = createSectionTree("claude", "overseer.sessions");
  const { provider: terminalTreeProvider, view: terminalTreeView } = createSectionTree("terminal", "overseer.terminals");
  const pinnedSessions = (): PinnedSession[] => [...treeProvider.pinnedSessions(), ...terminalTreeProvider.pinnedSessions()];
  // Switching tabs by hand should move the sidebar highlight too. A row already in the selection stays, so a multi-select survives.
  const selectSessionRow = (sessionId: string): void => {
    for (const { provider, view } of [{ provider: treeProvider, view: treeView }, { provider: terminalTreeProvider, view: terminalTreeView }]) {
      const sessionNode = provider.sessionNode(sessionId);
      if (sessionNode === undefined) {
        continue;
      }
      const isAlreadySelected = view.selection.some((node) => node.kind === "session" && node.pinned.sessionId === sessionId);
      if (view.visible && !isAlreadySelected) {
        void Promise.resolve(view.reveal(sessionNode, { select: true, focus: false })).catch(() => undefined);
      }
      return;
    }
  };
  const statusDecorations = new SessionStatusDecorations(registry, liveMonitor, backgroundWork, commsMonitor);
  const refreshTerminalDecoration = (terminal: vscode.Terminal): void => {
    const sessionId = sessionIdOfTerminal(terminal);
    if (sessionId !== undefined) {
      statusDecorations.refreshSession(sessionId);
    }
  };
  const repoService = new RepoService(log);
  let authorshipSource: SessionMeta[] | undefined;
  let authorshipByPrefix = new Map<string, CommitAuthorship[]>();
  // Rebuilt only when the index hands over a new session list.
  const commitAuthorship = (): Map<string, CommitAuthorship[]> => {
    if (authorshipSource !== sessionIndex.currentSessions) {
      authorshipSource = sessionIndex.currentSessions;
      authorshipByPrefix = indexCommitAuthorship(
        new Map(authorshipSource.map((meta) => [meta.sessionId, meta.commitHashes])),
      );
    }
    return authorshipByPrefix;
  };
  const repoTreeProvider = new RepoTreeProvider({
    repoService,
    sessionTitle,
    commitAuthorship,
  });
  const repoTreeView = vscode.window.createTreeView("overseer.repos", { treeDataProvider: repoTreeProvider });
  const repoRowDecorations = new RepoRowDecorations(repoService);
  repoService.setVisible(repoTreeView.visible);
  // A new resolver each time, so a folder that became a repo since the last update is found.
  const updateRepos = async (): Promise<void> => {
    repoService.setRepos(await resolveRepos(pinnedSessions(), createGitRootResolver()));
  };

  // Counts only ready sessions pinned in this view and still live, so ids left over from a closed window don't count.
  const updateReadyBadge = (): void => {
    const readyCount = treeProvider
      .pinnedSessions()
      .filter((pinned) => registry.isReady(pinned.sessionId) && liveMonitor.get(pinned.sessionId) !== undefined).length;
    const sessionWord = readyCount === 1 ? "session" : "sessions";
    treeView.badge = readyCount === 0 ? undefined : { value: readyCount, tooltip: `${readyCount} ${sessionWord} ready to look at` };
  };
  // Unsaved sessions sort by recency, so each one gets a saved place once; otherwise a finished turn moves it to the top.
  const saveUnorderedSessions = async (): Promise<void> => {
    // Other AIs' rows come and go with their session files, so they never take a saved place.
    const shownSessionIds = pinnedSessions()
      .filter((pinned) => !isNonClaudeSession(liveMonitor.get(pinned.sessionId)))
      .map((pinned) => pinned.sessionId);
    const savedOrder = registry.sessionOrder();
    const completedOrder = withUnorderedIdsFirst(savedOrder, shownSessionIds);
    if (completedOrder !== savedOrder) {
      await registry.setSessionOrder(completedOrder);
    }
  };
  // Codex and agy pick their own session ids, so the group and name chosen at launch are applied once the session is adopted.
  const recordAdoptedCliSessions = async (adoptedLaunches: AdoptedCliLaunch[]): Promise<void> => {
    for (const { sessionId, groupRef, sessionName } of adoptedLaunches) {
      if (groupRef !== undefined) {
        await registry.assign([sessionId], groupRef);
      }
      if (sessionName !== undefined) {
        await registry.setLabel(sessionId, sessionName);
        await registry.setTitleLocked(sessionId, true);
      }
    }
    if (adoptedLaunches.length > 0) {
      refreshTree();
    }
  };
  // Before the first scans no other AI's session looks live, so pruning then would drop every such group place.
  const pruneGoneCliAssignments = async (): Promise<void> => {
    if (!liveMonitor.hasScannedCliSessions()) {
      return;
    }
    const liveCliIds = liveMonitor.all().filter(isNonClaudeSession).map((cliSession) => cliSession.sessionId);
    if (await registry.pruneCliAssignments(liveCliIds, isSessionRunningHere)) {
      refreshTree();
    }
  };
  let cliAdoptionRetryTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleCliAdoptionRetry = (): void => {
    clearTimeout(cliAdoptionRetryTimer);
    const retryAtMs = nextCliAdoptionRetryMs();
    cliAdoptionRetryTimer =
      retryAtMs === undefined ? undefined : setTimeout(() => void adoptLiveCliSessions(), retryAtMs - Date.now() + CLI_ADOPTION_RETRY_SLACK_MS);
  };
  // The host notes when a launch was answered without announcing it, so its list is read again first.
  const adoptLiveCliSessions = async (): Promise<void> => {
    await refreshHostedSessions();
    await recordAdoptedCliSessions(adoptCliTerminals(liveMonitor.all()));
    await followAdoptedLaunches();
    await pruneGoneCliAssignments();
    scheduleCliAdoptionRetry();
  };
  const frontTabPublisher = new FrontTabPublisher((message) => log.appendLine(`[mobile] ${message}`));
  const snapshotPublisher = new SnapshotPublisher(
    () => ({
      ...sidebarSnapshot(treeProvider.groups(), {
        isRunning: (sessionId) => liveMonitor.get(sessionId) !== undefined || isSessionRunningHere(sessionId),
        isBusy: (sessionId) => liveMonitor.get(sessionId)?.status === "busy",
        isReady: (sessionId) => registry.isReady(sessionId),
        statusName: (sessionId) => sessionStatusFor(registry, sessionId)?.name,
        cliName: (sessionId) => cliNameOfRow(
          sessionId,
          cliSessionOfRow(sessionId, liveMonitor.get(sessionId), registry.pinnedCliSessions()) ?? liveMonitor.get(sessionId),
        ),
      }),
      recentFolders: recentFolders(
        (vscode.workspace.workspaceFolders ?? []).map(({ uri }) => uri.fsPath),
        sessionIndex.currentSessions,
      ),
      mainFolders: readMainFolders(),
      sessionCommands: parseSessionCommands(vscode.workspace.getConfiguration("overseer").get<unknown>("sessionCommands")),
    }),
    (message) => log.appendLine(`[mobile] ${message}`),
  );
  const refreshTree = (): void => {
    snapshotPublisher.schedule();
    void saveUnorderedSessions();
    treeProvider.refresh();
    terminalTreeProvider.refresh();
    updateReadyBadge();
    void updateRepos();
  };
  const adoptRevivedTerminalsOnce = async (): Promise<void> => {
    await clearDeadShellPids(registry);
    const liveSessions = await liveMonitor.refresh();
    const { adoptedAny, releasedAny, sessionSwitches } = await matchTerminalsToSessions(
      liveSessions,
      shellPidsBySessionId(registry),
    );
    if (adoptedAny || releasedAny) {
      refreshTree();
      statusDecorations.refresh();
    }
    for (const { fromSessionId, toSessionId } of sessionSwitches) {
      log.appendLine(`Session ${fromSessionId} became ${toSessionId} in the same terminal; moving its row`);
      await registry.copyTicketMarks(fromSessionId, toSessionId);
      await sessionAnalyzer.copySession(fromSessionId, toSessionId);
      const previousTitle = sessionTitle(fromSessionId);
      const isNewSession = !registry.isPinned(toSessionId) && findIndexedSession(toSessionId) === undefined;
      await registry.moveSession(fromSessionId, toSessionId);
      if (isNewSession) {
        void vscode.commands.executeCommand("overseer.nameClearedSession", toSessionId, previousTitle);
      }
    }
  };
  // Runs one at a time, so a switch is never moved twice; a call during a run asks for one more run after it.
  // A failed pass is logged so the rerun still happens and callers never see a rejection.
  let adoptRun: Promise<void> | undefined;
  let isAdoptRerunNeeded = false;
  const adoptRevivedTerminals = async (): Promise<void> => {
    if (adoptRun !== undefined) {
      isAdoptRerunNeeded = true;
      return adoptRun;
    }
    adoptRun = (async () => {
      do {
        isAdoptRerunNeeded = false;
        try {
          await adoptRevivedTerminalsOnce();
        } catch (error) {
          log.appendLine(`Matching terminals to sessions failed: ${String(error)}`);
        }
      } while (isAdoptRerunNeeded);
    })().finally(() => {
      adoptRun = undefined;
    });
    return adoptRun;
  };
  let isApplyingCloseOuts = false;
  const applyCloseOuts = async (sessions: SessionMeta[]): Promise<void> => {
    const doneStatus = doneStatusOf(configuredStatuses());
    if (isApplyingCloseOuts || doneStatus === undefined) {
      return;
    }
    isApplyingCloseOuts = true;
    try {
      const storedAppliedIds = registry.appliedCloseOutIds();
      const isFirstRun = storedAppliedIds === undefined;
      const { sessionIds, appliedIds } = closeOutsToApply(sessions, storedAppliedIds ?? [], isFirstRun, registry.sessionStatusIds());
      if (sessionIds.length > 0) {
        log.appendLine(`Closed out ${sessionIds.join(", ")}; marking ${doneStatus.name}`);
        await registry.setSessionStatus(sessionIds, doneStatus.id, CLOSE_OUT_REASON);
      }
      if (isFirstRun || appliedIds.length > 0) {
        await registry.addAppliedCloseOuts(appliedIds);
      }
    } finally {
      isApplyingCloseOuts = false;
    }
  };
  registry.onDidChange(() => {
    refreshTree();
    void sessionAnalyzer.loadMissingTitles(registry.pinnedSessionIds());
  });
  const showHostedSessions = (): void => {
    void addRowsForHostedSessions(registry, context.globalState);
    void adoptLiveCliSessions();
    refreshTree();
    statusDecorations.refresh();
  };
  const sessionPreview = new SessionPreview({
    extensionUri: context.extensionUri,
    registry,
    liveMonitor,
    summaryService,
    repoService,
    linkService,
    linkStatusService,
    findSessionMeta: findIndexedSession,
    sessionTitle,
  });
  const sessionFocus = new SessionFocusTracker(sessionPreview);
  const clearFocusedReady = (): void => {
    void registry.setReadySessionIds(readyIdsAfterFocus(registry.readySessionIds(), sessionFocus.focusedSessionId()));
  };
  sessionFocus.onDidChange(() => {
    if (sessionFocus.focusSource() === "terminal") {
      sessionPreview.close();
    }
    clearFocusedReady();
  });
  let previousTurnStatuses = liveMonitor.turnStatuses();
  const updateReadySessions = (): void => {
    const currentStatuses = liveMonitor.turnStatuses();
    const transitions = liveTransitions(previousTurnStatuses, currentStatuses);
    previousTurnStatuses = currentStatuses;
    void registry.setReadySessionIds(nextReadyIds({
      readyIds: registry.readySessionIds(),
      transitions,
      currentStatuses,
      focusedSessionId: sessionFocus.focusedSessionId(),
    }));
  };
  const sceneEvents = new SceneEventDirector();
  const officePanelProvider = new OfficeBridge({
    liveMonitor,
    registry,
    pinnedSessions,
    sessionTitle,
    sceneEvents,
    focusedSessionId: () => sessionFocus.focusedSessionId(),
    onDidChangeFocus: sessionFocus.onDidChange,
    globalState: context.globalState,
  });
  officeBridge = officePanelProvider;
  officePanelProvider.onDidChangeConnection(() => officeConnection.fire());
  const sessionPanelProvider = new SessionPanelProvider({
    extensionUri: context.extensionUri,
    registry,
    linkService,
    linkStatusService,
    statusConfig,
    liveMonitor,
    sessionFocus,
    sessionPreview,
    sessionAnalyzer,
    findSessionMeta: findIndexedSession,
    sessionTitle,
    globalState: context.globalState,
  });
  statusConfig.onDidChange(() => {
    refreshTree();
    SettingsPanel.notifyConfigChanged();
  });
  const mobileSwitch = new MobileSwitch(
    new HostLifecycle({
      directory: hostDir(),
      shippedDir: vscode.Uri.joinPath(context.extensionUri, "dist", "host").fsPath,
      startTaskName: startTaskNameFor(hostDir(), usualHostDir()),
      ownerId: context.globalStorageUri.fsPath,
      log: (message) => log.appendLine(`[mobile] ${message}`),
    }),
  );
  const jiraPanelProvider = new JiraPanelProvider(context.extensionUri, jiraService);
  const removeRows = async (sessionIds: string[]): Promise<void> => {
    await liveMonitor.refresh();
    for (const sessionId of sessionIds) {
      await registry.unpin(sessionId);
    }
  };
  const editGroups = async (edits: GroupEdit[]): Promise<void> => {
    if (edits.some(({ kind }) => kind === "move")) {
      // After /clear the row moves to the new session with its old group, so that must happen before the phone's move.
      await liveMonitor.refresh();
      await adoptRevivedTerminals();
    }
    await applyGroupEdits(registry, () => treeProvider.groups(), edits);
  };
  const indexRefreshTimer = setInterval(() => void sessionIndex.refresh(), INDEX_REFRESH_INTERVAL_MS);
  const showEndedTerminals = async (): Promise<void> => {
    if (await checkTabsAndHost()) {
      refreshTree();
      statusDecorations.refresh();
    }
  };
  const endedTerminalTimer = setInterval(() => void showEndedTerminals(), ENDED_TERMINAL_CHECK_INTERVAL_MS);

  context.subscriptions.push(
    log,
    registerTabSpotlightSync(log),
    mobileSwitch,
    snapshotPublisher,
    frontTabPublisher,
    new TakeOverWatcher((message) => log.appendLine(`[mobile] ${message}`), removeRows, editGroups),
    onDidChangeHostedSessions(showHostedSessions),
    onDidChangeHostedSessions(() => void frontTabPublisher.publish()),
    mobileSwitch.onDidChangeState(() => {
      snapshotPublisher.schedule();
      void frontTabPublisher.publish();
    }),
    sessionIndex,
    liveMonitor,
    usageMonitor,
    usagePanelProvider,
    vscode.window.registerWebviewViewProvider(USAGE_PANEL_VIEW_ID, usagePanelProvider),
    vscode.commands.registerCommand("overseer.refreshUsage", () => usagePanelProvider.refresh()),
    linkService,
    linkStatusService,
    jiraService,
    summaryService,
    sessionAnalyzer,
    analyzerTrigger,
    treeProvider,
    treeView,
    terminalTreeProvider,
    terminalTreeView,
    statusDecorations,
    vscode.window.registerFileDecorationProvider(statusDecorations),
    { dispose: () => clearInterval(indexRefreshTimer) },
    { dispose: () => clearInterval(endedTerminalTimer) },
    { dispose: () => clearTimeout(cliAdoptionRetryTimer) },
    repoService,
    repoTreeProvider,
    repoTreeView,
    repoRowDecorations,
    vscode.window.registerFileDecorationProvider(repoRowDecorations),
    repoTreeView.onDidChangeVisibility(({ visible }) => repoService.setVisible(visible)),
    vscode.workspace.registerTextDocumentContentProvider(COMMIT_DOCUMENT_SCHEME, new CommitDocumentProvider(repoService)),
    sessionIndex.onDidChange(() => repoTreeProvider.refresh()),
    ...registerRepoCommands({
      repoService,
      revealSession: async (sessionId) => {
        const sessionNode = treeProvider.sessionNode(sessionId);
        if (sessionNode === undefined) {
          return false;
        }
        await treeView.reveal(sessionNode, { select: true, focus: true });
        await vscode.commands.executeCommand("overseer.focusSession", sessionId);
        return true;
      },
    }),
    sessionIndex.onDidChange(refreshTree),
    sessionIndex.onDidChange((sessions) => void applyCloseOuts(sessions)),
    compactMonitor,
    sessionPreview,
    sessionFocus,
    sessionPanelProvider,
    vscode.window.registerWebviewViewProvider(SESSION_PANEL_VIEW_ID, sessionPanelProvider),
    sceneEvents,
    vscode.window.registerWebviewViewProvider(CORE_PANEL_VIEW_ID, new CorePanelProvider(sceneEvents)),
    vscode.window.registerWebviewViewProvider(DRAGON_PANEL_VIEW_ID, new DragonPanelProvider({ extensionUri: context.extensionUri, sceneEvents, liveMonitor, sessionFocus })),
    ...registerSceneEventCommands(sceneEvents),
    portraitIcons,
    portraitIcons.onDidChange(() => {
      treeProvider.refresh();
      terminalTreeProvider.refresh();
    }),
    officePanelProvider,
    officeConnection,
    vscode.window.registerWebviewViewProvider(OFFICE_PANEL_VIEW_ID, officePanelProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    ...registerOfficeCommands(officePanelProvider),
    jiraPanelProvider,
    vscode.window.registerWebviewViewProvider(JIRA_PANEL_VIEW_ID, jiraPanelProvider),
    ...registerJiraPanelCommands(jiraPanelProvider),
    sessionIndex.onDidChange(() => officePanelProvider.refresh()),
    compactMonitor.onDidChange(refreshTree),
    backgroundWork,
    sessionIndex.onDidChange(() => backgroundWork.refresh()),
    backgroundWork.onDidChange(() => {
      treeProvider.refresh();
      terminalTreeProvider.refresh();
    }),
    sessionAnalyzer.onDidChangeTitles(() => {
      officePanelProvider.refresh();
      treeProvider.refresh();
      terminalTreeProvider.refresh();
      repoTreeProvider.refresh();
      snapshotPublisher.schedule();
    }),
    ...registerCompactHookCommands(context, claudeHome, log),
    commsMonitor,
    ...registerCommsHookCommands(context, claudeHome, log, () => connectPanelProvider.refreshHookInstalled()),
    connectPanelProvider,
    vscode.window.registerWebviewViewProvider(CONNECT_PANEL_VIEW_ID, connectPanelProvider),
    new ConversationPanels(context.extensionUri, commsMonitor, liveMonitor),
    ...registerConnectNotifications(commsMonitor, liveMonitor),
    liveMonitor.onDidChange(() => {
      void adoptLiveCliSessions();
      updateReadySessions();
      refreshTree();
      void adoptRevivedTerminals();
    }),
    vscode.window.onDidOpenTerminal((openedTerminal) => {
      scheduleCliAdoptionRetry();
      refreshTree();
      refreshTerminalDecoration(openedTerminal);
      void adoptRevivedTerminals();
    }),
    // A reload can bring a tab back without its name; renaming needs the tab active, so it waits for focus.
    vscode.window.onDidChangeActiveTerminal((activeTerminal) => {
      const sessionId = activeTerminal === undefined ? undefined : sessionIdOfTerminal(activeTerminal);
      if (activeTerminal === undefined || sessionId === undefined) {
        return;
      }
      selectSessionRow(sessionId);
      const expectedName = sessionTitle(sessionId);
      if (expectedName !== sessionId && activeTerminal.name !== expectedName) {
        void vscode.commands.executeCommand("workbench.action.terminal.renameWithArg", { name: expectedName });
      }
    }),
    vscode.window.onDidCloseTerminal((closedTerminal) => {
      refreshTree();
      refreshTerminalDecoration(closedTerminal);
      void sessionIndex.refresh();
      void liveMonitor.refresh();
    }),
    // Other windows write the same globalState; re-read it when this window comes back into focus.
    vscode.window.onDidChangeWindowState((windowState) => {
      if (windowState.focused) {
        registry.notifyExternalChange();
        clearFocusedReady();
        statusConfig.notifyExternalChange();
        void sessionAnalyzer.reloadTitles(registry.pinnedSessionIds());
        repoService.refreshAll();
        void sessionIndex.refresh();
        void liveMonitor.refresh();
      }
    }),
    ...registerCommands({
      claudeHome,
      sessionIndex,
      liveMonitor,
      registry,
      summaryService,
      sessionViews: [treeView, terminalTreeView],
      sessionPreview,
      pinnedSessions,
      sessionAnalyzer,
      sessionFocus,
      shownTitle: titleOf,
      adoptCliSessions: adoptLiveCliSessions,
      log,
    }),
    ...registerWorkspaceCommands({ registry, sessionIndex, liveMonitor, pinnedSessions, log }),
    ...registerHandoffCommands({
      claudeHome,
      sessionIndex,
      liveMonitor,
      registry,
      sessionFocus,
      pinnedSessions,
      groupSessionIdsHolding: (sessionId) => treeProvider.groupSessionIdsHolding(sessionId),
      log,
    }),
    ...registerWhereAreWeCommands({ claudeHome, registry, liveMonitor, findSessionMeta: findIndexedSession, sessionTitle, log }),
    vscode.commands.registerCommand("overseer.openHistory", () =>
      HistoryPanel.show({ extensionUri: context.extensionUri, sessionIndex, liveMonitor, registry, claudeHome }),
    ),
    ...registerStatusCommands({ jiraService, linkStatusService, statusConfig }),
    ...registerSettingsCommands({
      extensionUri: context.extensionUri,
      statusConfig,
      refreshProjects: jiraProjectRefresher(linkStatusService, statusConfig),
      mobileSwitch,
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("overseer")) {
        refreshTree();
      }
    }),
  );
  void adoptRevivedTerminals();
  void sessionAnalyzer.loadMissingTitles(registry.pinnedSessionIds());

  void sessionIndex.refresh();
}

export function deactivate(): void {}

// A session nothing names yet shows its id, which counts as the index having no title.
function shownTitleOf(
  sessionId: string,
  registry: Registry,
  sessionAnalyzer: SessionAnalyzer,
  findIndexedSession: (sessionId: string) => SessionMeta | undefined,
): ShownSessionTitle {
  const meta = findIndexedSession(sessionId);
  const shownTitle = shownSessionTitle({
    label: registry.labels()[sessionId],
    isLocked: registry.isTitleLocked(sessionId),
    analyzerTitle: sessionAnalyzer.analyzerTitle(sessionId),
    indexedTitle: meta === undefined ? undefined : displayTitle(meta),
  });
  return shownTitle ?? { text: sessionId, source: "index" };
}

// A dead shell's pid can be reused by a later process, which would then match the wrong session.
async function clearDeadShellPids(registry: Registry): Promise<void> {
  for (const [sessionId, terminalSession] of Object.entries(registry.terminalSessions())) {
    if (terminalSession.shellPid !== undefined && !isProcessAlive(terminalSession.shellPid)) {
      await registry.setTerminalShellPid(sessionId, undefined);
    }
  }
}

function shellPidsBySessionId(registry: Registry): Record<string, number | undefined> {
  return Object.fromEntries(
    Object.entries(registry.terminalSessions()).map(([sessionId, terminalSession]) => [sessionId, terminalSession.shellPid]),
  );
}
