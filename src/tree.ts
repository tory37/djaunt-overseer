import { randomUUID } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { BackgroundTask } from "./backgroundWork";
import { backgroundWorkDescription, backgroundWorkTooltipLines, isRunningInBackground } from "./backgroundWorkText";
import { buildSectionGroups, nestSubagents, SUBAGENTS_REF, PinnedSession, pinnedSessionTitle, SessionGroup, SessionSection } from "./grouping";
import { SessionMeta } from "./indexer";
import { cliRowTitles, cliSessionOfRow, isNonClaudeSession, restingCliSession, sessionContextValue, sessionRowText, withCliRows } from "./cliSessions";
import { LiveSession, turnStatus } from "./liveParse";
import { LiveSessionMonitor } from "./liveSessions";
import { groupIconColorId } from "./groupIcons";
import { GroupRef, Registry, TerminalSession, userGroupRef } from "./registry";
import { moveBeside } from "./reorder";
import { otherReposLabel } from "./repoFilter";
import { READY_DESCRIPTION } from "./sessionActivityDecoration";
import { SessionIconState, sessionIconName, sessionIconSpec } from "./sessionIcons";
import { CompactMonitor } from "./compactMonitor";
import { SessionIndex } from "./sessionIndex";
import { sessionStatusFor, sessionStatusUri } from "./sessionStatusView";
import { MarkedStatus } from "./sessionStatuses";
import type { PortraitIcons } from "./portraitIcons";
import { hiddenLabelTicketKeys } from "./sessionTitle";
import { findSessionTerminal, isSessionRunningHere } from "./terminals";

export type TreeNode =
  | { kind: "group"; group: SessionGroup }
  | { kind: "session"; pinned: PinnedSession; groupRef: GroupRef };

type SessionNode = Extract<TreeNode, { kind: "session" }>;
type GroupNode = Extract<TreeNode, { kind: "group" }>;

interface DraggedSession {
  sessionId: string;
  isNested: boolean;
  groupRef: GroupRef;
}

interface DragPayload {
  draggedSessions: DraggedSession[];
  draggedGroupRefs: GroupRef[];
}

const TREE_DRAG_MIME = "application/vnd.code.tree.overseer.sessions";

export class SessionTreeProvider
  implements vscode.TreeDataProvider<TreeNode>, vscode.TreeDragAndDropController<TreeNode>
{
  readonly dragMimeTypes = [TREE_DRAG_MIME];
  readonly dropMimeTypes = [TREE_DRAG_MIME];
  private readonly treeChangeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.treeChangeEmitter.event;

  constructor(
    private readonly section: SessionSection,
    private readonly sessionIndex: SessionIndex,
    private readonly liveMonitor: LiveSessionMonitor,
    private readonly registry: Registry,
    private readonly compactMonitor: CompactMonitor,
    private readonly analyzerTitles: () => Record<string, string>,
    private readonly portraits: PortraitIcons,
    private readonly backgroundTasks: (sessionId: string) => BackgroundTask[],
  ) {}

  refresh(): void {
    this.treeChangeEmitter.fire();
  }

  getChildren(parentNode?: TreeNode): TreeNode[] {
    if (parentNode === undefined) {
      return nestSubagents(this.currentGroups()).map((group) => ({ kind: "group", group }));
    }
    const rows = parentNode.kind === "group" ? parentNode.group.sessions : parentNode.pinned.children ?? [];
    return rows.map((pinned) => ({ kind: "session", pinned, groupRef: nodeGroupRef(parentNode) }));
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.kind === "group") {
      const userGroupRefs = this.registry.userGroupsInActiveWorkspace().map((group) => userGroupRef(group.id));
      const iconColorId = groupIconColorId(node.group.ref, userGroupRefs);
      return groupTreeItem(node.group, this.registry.isGroupCollapsed(this.collapseKey(node.group.ref)), iconColorId);
    }
    const status = sessionStatusFor(this.registry, node.pinned.sessionId);
    if (node.pinned.terminal !== undefined) {
      return terminalTreeItem(node.pinned, node.pinned.terminal, status);
    }
    const sessionId = node.pinned.sessionId;
    const portrait = this.portraits.isEnabled()
      ? (state: SessionIconState, hasSpinner: boolean) =>
        this.portraits.icon(this.registry.avatarSeed(sessionId), this.registry.avatarLook(sessionId), state, hasSpinner)
      : undefined;
    return sessionTreeItem(
      node.pinned,
      this.liveMonitor.get(sessionId),
      cliSessionOfRow(sessionId, this.liveMonitor.get(sessionId), this.registry.pinnedCliSessions()),
      this.compactMonitor.isCompacting(sessionId),
      status,
      portrait,
      this.backgroundTasks(sessionId),
      this.registry.isReady(sessionId),
    );
  }

  handleDrag(sourceNodes: readonly TreeNode[], dataTransfer: vscode.DataTransfer): void {
    const draggedSessions = sourceNodes
      .filter((node): node is SessionNode => node.kind === "session")
      .map((node) => ({ sessionId: node.pinned.sessionId, groupRef: node.groupRef, isNested: node.pinned.parentSessionId !== undefined }));
    const draggedGroupRefs = sourceNodes
      .filter((node): node is GroupNode => node.kind === "group")
      .map((node) => node.group.ref)
      .filter(ref => ref !== SUBAGENTS_REF);
    const payload: DragPayload = { draggedSessions, draggedGroupRefs };
    dataTransfer.set(TREE_DRAG_MIME, new vscode.DataTransferItem(payload));
  }

  async handleDrop(targetNode: TreeNode | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    const payload = dataTransfer.get(TREE_DRAG_MIME)?.value as DragPayload | undefined;
    if (payload === undefined || (targetNode !== undefined && nodeGroupRef(targetNode) === SUBAGENTS_REF)) {
      return;
    }
    if (payload.draggedSessions.length > 0) {
      await this.dropSessions(payload.draggedSessions, targetNode);
    } else if (payload.draggedGroupRefs.length > 0) {
      await this.dropGroups(payload.draggedGroupRefs, targetNode);
    }
  }

  // A drop on blank space has no group to land in, so it asks for a new one.
  private async dropSessions(draggedSessions: DraggedSession[], droppedOnNode: TreeNode | undefined): Promise<void> {
    let targetNode = droppedOnNode ?? (await this.promptNewGroupNode());
    if (droppedOnNode?.kind === "session" && draggedSessions.some((dragged) => dragged.sessionId === droppedOnNode.pinned.sessionId)) {
      return;
    }
    while (targetNode?.kind === "session" && targetNode.pinned.parentSessionId !== undefined) {
      targetNode = this.getParent(targetNode);
    }
    if (targetNode === undefined) {
      return;
    }
    const targetGroupRef = nodeGroupRef(targetNode);
    const draggedSessionIds = draggedSessions.map((dragged) => dragged.sessionId);
    const targetGroup = this.currentGroups().find((group) => group.ref === targetGroupRef);
    const targetGroupSessionIds = targetGroup?.sessions.map((pinned) => pinned.sessionId) ?? [];
    const movedIntoGroupIds = draggedSessions
      .filter((dragged) => dragged.isNested || dragged.groupRef !== targetGroupRef)
      .map((dragged) => dragged.sessionId);
    if (movedIntoGroupIds.length > 0) {
      await this.registry.assign(movedIntoGroupIds, targetGroupRef);
    }

    const reorderedGroupSessionIds =
      targetNode.kind === "group"
        ? [...draggedSessionIds, ...targetGroupSessionIds.filter((sessionId) => !draggedSessionIds.includes(sessionId))]
        : moveBeside(targetGroupSessionIds, draggedSessionIds, nodeSessionId(targetNode));
    const otherOrderedSessionIds = this.registry
      .sessionOrder()
      .filter((sessionId) => !reorderedGroupSessionIds.includes(sessionId));
    await this.registry.setSessionOrder([...otherOrderedSessionIds, ...reorderedGroupSessionIds]);
  }

  private async promptNewGroupNode(): Promise<GroupNode | undefined> {
    const enteredName = await vscode.window.showInputBox({ prompt: "New group name", placeHolder: "PROJ-2567 login timeout" });
    const groupName = enteredName?.trim();
    if (!groupName) {
      return undefined;
    }
    const newGroup = await this.registry.createGroup(groupName, randomUUID());
    const group: SessionGroup = { ref: userGroupRef(newGroup.id), kind: "user", label: newGroup.name, sessions: [] };
    return { kind: "group", group };
  }

  private async dropGroups(draggedGroupRefs: GroupRef[], targetNode: TreeNode | undefined): Promise<void> {
    const targetGroupRef = targetNode === undefined ? undefined : nodeGroupRef(targetNode);
    const displayedGroupRefs = this.currentGroups().map((group) => group.ref);
    const reorderedGroupRefs = moveBeside(displayedGroupRefs, draggedGroupRefs, targetGroupRef);
    const otherGroupRefs = this.registry.groupOrder().filter((groupRef) => !reorderedGroupRefs.includes(groupRef));
    await this.registry.setGroupOrder([...reorderedGroupRefs, ...otherGroupRefs]);
  }

  async saveExpansion(node: TreeNode, isExpanded: boolean): Promise<void> {
    if (node.kind === "group") {
      await this.registry.setGroupCollapsed(this.collapseKey(node.group.ref), !isExpanded);
    }
  }

  // A group can show in both views, and each view keeps its own collapsed state for it.
  private collapseKey(groupRef: GroupRef): string {
    return this.section === "terminal" ? `terminal|${groupRef}` : groupRef;
  }

  // TreeView.reveal walks up from the node it shows, so every node needs its parent.
  getParent(node: TreeNode): TreeNode | undefined {
    if (node.kind === "group") {
      return undefined;
    }
    if (node.pinned.parentSessionId !== undefined) {
      return this.sessionNode(node.pinned.parentSessionId);
    }
    const parentGroup = nestSubagents(this.currentGroups()).find((group) => group.ref === node.groupRef);
    return parentGroup === undefined ? undefined : { kind: "group", group: parentGroup };
  }

  sessionNode(sessionId: string): SessionNode | undefined {
    for (const group of nestSubagents(this.currentGroups())) {
      const rows = [...group.sessions];
      for (const pinned of rows) {
        if (pinned.sessionId === sessionId) {
          return { kind: "session", pinned, groupRef: group.ref };
        }
        rows.push(...(pinned.children ?? []));
      }
    }
    return undefined;
  }

  groups(): SessionGroup[] {
    return this.currentGroups();
  }

  groupSessionIdsHolding(sessionId: string): string[] {
    const holdingGroup = this.currentGroups().find((group) => group.sessions.some((pinned) => pinned.sessionId === sessionId));
    return holdingGroup?.sessions.map((pinned) => pinned.sessionId) ?? [];
  }

  pinnedSessions(): PinnedSession[] {
    return this.currentGroups().flatMap((group) => group.sessions);
  }

  private currentGroups(): SessionGroup[] {
    const sessionsById = new Map<string, SessionMeta>(
      this.sessionIndex.currentSessions.map((meta) => [meta.sessionId, meta]),
    );
    const cliSessions = this.liveMonitor.all().filter(isNonClaudeSession);
    const pinnedCliSessions = Object.entries(this.registry.pinnedCliSessions()).map(([sessionId, pinned]) => restingCliSession(sessionId, pinned));
    const pinnedSessionIds = withCliRows(this.registry.pinnedSessionIdsInActiveWorkspace(), cliSessions, [
      ...this.registry.pinnedSessionIds(),
      ...this.registry.hiddenCliSessionIds(),
    ]);
    return buildSectionGroups(
      {
        pinnedSessionIds,
        parentSessionIds: new Map(cliSessions.map(session => [session.sessionId, session.parentSessionId])),
        sessionsById,
        userGroups: this.registry.userGroupsInActiveWorkspace(),
        assignments: this.registry.assignments(),
        labels: { ...cliRowTitles([...pinnedCliSessions, ...cliSessions]), ...this.registry.labels() },
        analyzerTitles: this.analyzerTitles(),
        titleLocks: this.registry.titleLocks(),
        pendingSessions: this.registry.pendingSessions(),
        terminalSessions: this.registry.terminalSessions(),
        groupOrder: this.registry.groupOrder(),
        sessionOrder: this.registry.sessionOrder(),
      },
      this.section,
    );
  }

  dispose(): void {
    this.treeChangeEmitter.dispose();
  }
}

function nodeGroupRef(node: TreeNode): GroupRef {
  return node.kind === "group" ? node.group.ref : node.groupRef;
}

function nodeSessionId(node: SessionNode): string {
  return node.pinned.sessionId;
}

function groupTreeItem(group: SessionGroup, isCollapsed: boolean, iconColorId: string): vscode.TreeItem {
  const collapsibleState = isCollapsed
    ? vscode.TreeItemCollapsibleState.Collapsed
    : vscode.TreeItemCollapsibleState.Expanded;
  const treeItem = new vscode.TreeItem(group.label, collapsibleState);
  treeItem.id = `group:${group.ref}`;
  treeItem.description = String(group.sessions.length);
  treeItem.iconPath = new vscode.ThemeIcon("folder", new vscode.ThemeColor(iconColorId));
  treeItem.contextValue = `group.${group.kind}`;
  return treeItem;
}

type SessionState = Exclude<SessionIconState, "duplicate" | "compacting" | "ready">;

function sessionState(sessionId: string, liveSession: LiveSession | undefined): SessionState {
  if (isSessionRunningHere(sessionId)) {
    return liveSession !== undefined && turnStatus(liveSession) === "busy" ? "working" : "running";
  }
  return liveSession === undefined ? "suspended" : "elsewhere";
}

function overlayIconState(state: SessionState, isCompacting: boolean, isReady: boolean): SessionIconState {
  if (isCompacting) {
    return "compacting";
  }
  const isIdleAndLive = state === "running" || state === "elsewhere";
  return isReady && isIdleAndLive ? "ready" : state;
}

type PortraitIcon = (state: SessionIconState, hasSpinner: boolean) => vscode.Uri | undefined;

const BACKGROUND_WORK_ICON = "loading~spin";

function sessionStateIcon(state: SessionIconState, hasSpinner: boolean): vscode.ThemeIcon {
  if (hasSpinner) {
    return new vscode.ThemeIcon(BACKGROUND_WORK_ICON, new vscode.ThemeColor(sessionIconSpec(state).colorId));
  }
  const configuredName = vscode.workspace.getConfiguration("overseer.sessionIcons").get<string>(state);
  return new vscode.ThemeIcon(sessionIconName(state, configuredName), new vscode.ThemeColor(sessionIconSpec(state).colorId));
}

function sessionTreeItem(
  pinned: PinnedSession,
  liveSession: LiveSession | undefined,
  cliSession: LiveSession | undefined,
  isCompacting: boolean,
  status: MarkedStatus | undefined,
  portrait: PortraitIcon | undefined,
  backgroundTasks: BackgroundTask[],
  isReady: boolean,
): vscode.TreeItem {
  const state = sessionState(pinned.sessionId, liveSession);
  // The menu still follows the running state; only the icon and tooltip say compacting or ready.
  // A cancelled compaction runs no hook and leaves its marker, but its turn is over.
  const iconState = overlayIconState(state, isCompacting && liveSession?.status === "busy", isReady);
  const isShownReady = iconState === "ready";
  const hasBackgroundShell = liveSession?.hasBackgroundShell ?? false;
  // Ready's bell wins over the background work spinner.
  const hasSpinner = !isShownReady && isRunningInBackground(backgroundTasks, hasBackgroundShell);
  // With portraits on, the row shows the session's pixel guy with the state in his corner, but ready is too easy to miss there.
  const stateIcon = (shownState: SessionIconState) =>
    (isShownReady ? undefined : portrait?.(shownState, hasSpinner)) ?? sessionStateIcon(shownState, hasSpinner);
  const expansion = pinned.children?.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
  const treeItem = new vscode.TreeItem(pinnedSessionTitle(pinned), expansion);
  treeItem.id = `session:${pinned.sessionId}`;
  treeItem.resourceUri = sessionStatusUri(pinned.sessionId);
  const nowMs = Date.now();
  const backgroundLines = backgroundWorkTooltipLines(backgroundTasks, hasBackgroundShell, nowMs);
  const copyCount = liveSession?.processCount ?? 0;
  const copiesText = copyCount > 1 ? `${copyCount} copies running` : "";
  const backgroundText = backgroundWorkDescription(backgroundTasks, hasBackgroundShell, nowMs);
  const readyText = isShownReady ? READY_DESCRIPTION : "";
  const { description, aiTooltip } = sessionRowText(cliSession ?? liveSession, [
    readyText,
    backgroundText,
    copiesText,
    sessionDescription(pinned, cliSession !== undefined),
  ]);
  treeItem.description = description;
  treeItem.tooltip = sessionTooltip(pinned, sessionIconSpec(iconState).label, status, backgroundLines, aiTooltip);
  treeItem.iconPath = stateIcon(copyCount > 1 ? "duplicate" : iconState);
  treeItem.contextValue = sessionContextValue(state, pinned.isTitleLocked === true, (cliSession ?? liveSession)?.kind);
  treeItem.command = { command: "overseer.clickSession", title: "Open", arguments: [pinned.sessionId] };
  return treeItem;
}

function terminalTreeItem(pinned: PinnedSession, terminalSession: TerminalSession, status: MarkedStatus | undefined): vscode.TreeItem {
  const isOpen = findSessionTerminal(pinned.sessionId) !== undefined;
  const treeItem = new vscode.TreeItem(pinnedSessionTitle(pinned), vscode.TreeItemCollapsibleState.None);
  treeItem.id = `session:${pinned.sessionId}`;
  treeItem.resourceUri = sessionStatusUri(pinned.sessionId);
  const repoName = path.basename(terminalSession.cwd);
  treeItem.description = isOpen ? repoName : `${repoName} · closed`;
  const iconColorId = sessionIconSpec(isOpen ? "running" : "suspended").colorId;
  treeItem.iconPath = new vscode.ThemeIcon("terminal-bash", new vscode.ThemeColor(iconColorId));
  treeItem.tooltip = sessionTooltip(pinned, `Terminal ${isOpen ? "open" : "closed"}`, status, []);
  treeItem.contextValue = `terminal.${isOpen ? "open" : "closed"}`;
  treeItem.command = { command: "overseer.clickSession", title: "Open", arguments: [pinned.sessionId] };
  return treeItem;
}

// A ticket key typed into the name stays visible after the analyzer renames the row.
function sessionDescription(pinned: PinnedSession, isOtherCli: boolean): string {
  const hiddenTicketText = hiddenLabelTicketKeys(pinned.label, pinnedSessionTitle(pinned)).join(", ");
  if (pinned.meta !== undefined || isOtherCli) {
    return hiddenTicketText;
  }
  const placeText = pinned.pending ? `${path.basename(pinned.pending.cwd)} · new` : "not found in index";
  return [hiddenTicketText, placeText].filter(Boolean).join(" · ");
}

function sessionPlace(pinned: PinnedSession): string {
  const meta = pinned.meta;
  if (meta === undefined) {
    return "";
  }
  const repoName = path.basename(meta.resumeCwd ?? meta.startCwd);
  return [repoName, meta.gitBranch, otherReposLabel(meta)]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");
}

// The Session sidebar holds the details; the hover names the session, its state, and where it runs.
function sessionTooltip(
  pinned: PinnedSession,
  stateLabel: string,
  status: MarkedStatus | undefined,
  backgroundLines: string[],
  aiTooltip?: string,
): vscode.MarkdownString {
  const statusSuffix = status === undefined ? "" : ` · $(${status.icon}) ${escapeMarkdown(status.name)}`;
  const aiLine = aiTooltip === undefined ? "" : `\n\n${escapeMarkdown(aiTooltip)}`;
  const place = sessionPlace(pinned);
  const placeLine = place === "" ? "" : `\n\n${escapeMarkdown(place)}`;
  const backgroundText = backgroundLines.map((line) => `\n\n${line}`).join("");
  const tooltip = new vscode.MarkdownString(
    `**${escapeMarkdown(pinnedSessionTitle(pinned))}** · ${stateLabel}${statusSuffix}${aiLine}${placeLine}${backgroundText}`,
  );
  tooltip.supportThemeIcons = true;
  return tooltip;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, "\\$&");
}
