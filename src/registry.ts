import { hasWorkstreamEdits, readWorkstreamEdits, WorkstreamEdits } from "./workstreamEdits";
import {
  assignWorkspace,
  DEFAULT_WORKSPACE_ID,
  dropWorkspace,
  EMPTY_WORKSPACE_SNAPSHOT,
  idsInWorkspace,
  withDefaultWorkspace,
  Workspace,
  WorkspaceByItem,
  workspaceOf,
  WorkspaceSnapshot,
} from "./workspaces";

export interface KeyValueStore {
  get<Value>(key: string): Value | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export interface UserGroup {
  id: string;
  name: string;
}

export const UNGROUPED_REF = "ungrouped";
export type GroupRef = string;
const USER_GROUP_PREFIX = "user:";

export function userGroupRef(groupId: string): GroupRef {
  return `${USER_GROUP_PREFIX}${groupId}`;
}

export function userGroupIdOf(groupRef: GroupRef): string | undefined {
  return groupRef.startsWith(USER_GROUP_PREFIX) ? groupRef.slice(USER_GROUP_PREFIX.length) : undefined;
}

const PINNED_KEY = "overseer.pinnedSessionIds";
const GROUPS_KEY = "overseer.userGroups";
const ASSIGNMENTS_KEY = "overseer.groupAssignments";
const CLI_SESSIONS_KEY = "overseer.codexSessionIds";
const PINNED_CLI_SESSIONS_KEY = "overseer.pinnedCliSessions";
const HIDDEN_CLI_SESSIONS_KEY = "overseer.hiddenCliSessionIds";
const LABELS_KEY = "overseer.sessionLabels";
const TITLE_LOCKS_KEY = "overseer.titleLocks";
const PENDING_KEY = "overseer.pendingSessions";
const GROUP_ORDER_KEY = "overseer.groupOrder";
const SESSION_ORDER_KEY = "overseer.sessionOrder";
const LINK_MARKS_KEY = "overseer.linkMarks";
// The first key held edits the old seed made up from link marks, so real user edits start fresh here.
const WORKSTREAM_EDITS_KEY = "overseer.workstreamEdits.v2";
const COLLAPSED_GROUPS_KEY = "overseer.collapsedGroupRefs";
const TERMINAL_SESSIONS_KEY = "overseer.terminalSessions";
const SESSION_STATUS_KEY = "overseer.sessionStatusIds";
const SESSION_STATUS_REASON_KEY = "overseer.sessionStatusReasons";
const WORKSPACES_KEY = "overseer.workspaces";
const ACTIVE_WORKSPACE_KEY = "overseer.activeWorkspaceId";
const SESSION_WORKSPACE_KEY = "overseer.workspaceOfSession";
const GROUP_WORKSPACE_KEY = "overseer.workspaceOfGroup";
const WORKSPACE_SNAPSHOTS_KEY = "overseer.workspaceSnapshots";
const AVATAR_SEEDS_KEY = "overseer.avatarSeeds";
const AVATAR_LOOKS_KEY = "overseer.avatarLooks";
const APPLIED_CLOSE_OUTS_KEY = "overseer.appliedCloseOuts";
const READY_SESSIONS_KEY = "overseer.readySessionIds";

export type LinkMark = "pinned" | "removed";
export type LinkMarks = Record<string, LinkMark>;

export interface PendingSession {
  cwd: string;
  createdAtMs: number;
}

// What a Codex or Antigravity row needs once its session is no longer live, since no index has it.
export interface PinnedCliSession {
  kind: string;
  cwd?: string;
  model?: string;
}

export interface TerminalSession {
  cwd: string;
  createdAtMs: number;
  shellPid?: number;
}

// Each field lives under its own key so two windows writing different fields don't clobber each other.
export class Registry {
  private readonly changeListeners: Array<() => void> = [];

  constructor(private readonly store: KeyValueStore) {}

  onDidChange(listener: () => void): { dispose(): void } {
    this.changeListeners.push(listener);
    return {
      dispose: () => {
        const listenerIndex = this.changeListeners.indexOf(listener);
        if (listenerIndex !== -1) {
          this.changeListeners.splice(listenerIndex, 1);
        }
      },
    };
  }

  pinnedSessionIds(): string[] {
    return this.store.get<string[]>(PINNED_KEY) ?? [];
  }

  isPinned(sessionId: string): boolean {
    return this.pinnedSessionIds().includes(sessionId);
  }

  // Pinning a session from another workspace brings it into the active one, so it shows up where it was opened.
  async pin(sessionId: string): Promise<void> {
    if (this.hiddenCliSessionIds().includes(sessionId)) {
      await this.write(HIDDEN_CLI_SESSIONS_KEY, this.hiddenCliSessionIds().filter((hiddenId) => hiddenId !== sessionId));
    }
    if (!this.isPinned(sessionId)) {
      await this.write(PINNED_KEY, [...this.pinnedSessionIds(), sessionId]);
    }
    if (workspaceOf(sessionId, this.sessionWorkspaces()) !== this.activeWorkspaceId()) {
      await this.moveToWorkspace([sessionId], this.activeWorkspaceId());
    }
  }

  pinnedSessionIdsInWorkspace(workspaceId: string): string[] {
    return idsInWorkspace(this.pinnedSessionIds(), this.sessionWorkspaces(), workspaceId);
  }

  pinnedSessionIdsInActiveWorkspace(): string[] {
    return this.pinnedSessionIdsInWorkspace(this.activeWorkspaceId());
  }

  pinnedCliSessions(): Record<string, PinnedCliSession> {
    return this.store.get<Record<string, PinnedCliSession>>(PINNED_CLI_SESSIONS_KEY) ?? {};
  }

  async pinCliSession(sessionId: string, { kind, cwd, model }: PinnedCliSession): Promise<void> {
    await this.write(PINNED_CLI_SESSIONS_KEY, { ...this.pinnedCliSessions(), [sessionId]: { kind, cwd, model } });
    await this.pin(sessionId);
  }

  hiddenCliSessionIds(): string[] {
    return this.store.get<string[]>(HIDDEN_CLI_SESSIONS_KEY) ?? [];
  }

  // A live Codex or Antigravity session is a row without being pinned, so its removal is kept until it is gone.
  async hideCliSession(sessionId: string): Promise<void> {
    await this.unpin(sessionId);
    await this.write(HIDDEN_CLI_SESSIONS_KEY, [...new Set([...this.hiddenCliSessionIds(), sessionId])]);
  }

  async unpin(sessionId: string): Promise<void> {
    await this.write(PINNED_KEY, this.pinnedSessionIds().filter((pinnedId) => pinnedId !== sessionId));
    await this.write(SESSION_ORDER_KEY, this.sessionOrder().filter((orderedId) => orderedId !== sessionId));
    const { [sessionId]: _removedPending, ...remainingPending } = this.pendingSessions();
    await this.write(PENDING_KEY, remainingPending);
    const { [sessionId]: _removedTerminal, ...remainingTerminals } = this.terminalSessions();
    await this.write(TERMINAL_SESSIONS_KEY, remainingTerminals);
    if (this.pinnedCliSessions()[sessionId] !== undefined) {
      const { [sessionId]: _removedCliSession, ...remainingCliSessions } = this.pinnedCliSessions();
      await this.write(PINNED_CLI_SESSIONS_KEY, remainingCliSessions);
    }
    await this.write(SESSION_WORKSPACE_KEY, assignWorkspace(this.sessionWorkspaces(), [sessionId], DEFAULT_WORKSPACE_ID));
  }

  userGroups(): UserGroup[] {
    return this.store.get<UserGroup[]>(GROUPS_KEY) ?? [];
  }

  userGroupsInActiveWorkspace(): UserGroup[] {
    const groupIds = idsInWorkspace(
      this.userGroups().map((group) => group.id),
      this.groupWorkspaces(),
      this.activeWorkspaceId(),
    );
    return this.userGroups().filter((group) => groupIds.includes(group.id));
  }

  async createGroup(name: string, groupId: string): Promise<UserGroup> {
    const newGroup = { id: groupId, name };
    await this.write(GROUPS_KEY, [...this.userGroups(), newGroup]);
    if (this.activeWorkspaceId() !== DEFAULT_WORKSPACE_ID) {
      await this.write(GROUP_WORKSPACE_KEY, assignWorkspace(this.groupWorkspaces(), [groupId], this.activeWorkspaceId()));
    }
    return newGroup;
  }

  async renameGroup(groupId: string, name: string): Promise<void> {
    const renamedGroups = this.userGroups().map((group) => (group.id === groupId ? { ...group, name } : group));
    await this.write(GROUPS_KEY, renamedGroups);
  }

  async deleteGroup(groupId: string): Promise<void> {
    const deletedRef = userGroupRef(groupId);
    const remainingAssignments = Object.fromEntries(
      Object.entries(this.assignments()).filter(([, groupRef]) => groupRef !== deletedRef),
    );
    await this.write(ASSIGNMENTS_KEY, remainingAssignments);
    await this.write(
      GROUPS_KEY,
      this.userGroups().filter((group) => group.id !== groupId),
    );
    await this.write(GROUP_WORKSPACE_KEY, assignWorkspace(this.groupWorkspaces(), [groupId], DEFAULT_WORKSPACE_ID));
  }

  assignments(): Record<string, GroupRef> {
    return this.store.get<Record<string, GroupRef>>(ASSIGNMENTS_KEY) ?? {};
  }

  async assign(sessionIds: string[], groupRef: GroupRef): Promise<void> {
    const updatedAssignments = { ...this.assignments() };
    for (const sessionId of sessionIds) {
      updatedAssignments[sessionId] = groupRef;
    }
    await this.write(ASSIGNMENTS_KEY, updatedAssignments);
  }

  cliSessionIds(): string[] {
    return this.store.get<string[]>(CLI_SESSIONS_KEY) ?? [];
  }

  // A Codex or agy id looks like a Claude id, so ids seen live as either are kept to know whose group place to drop once nothing shows them.
  async pruneCliAssignments(liveCliIds: string[], isShownByTerminal: (sessionId: string) => boolean): Promise<boolean> {
    const knownCliIds = [...new Set([...this.cliSessionIds(), ...liveCliIds])];
    const liveIds = new Set(liveCliIds);
    const isGone = (sessionId: string): boolean => !liveIds.has(sessionId) && !isShownByTerminal(sessionId);
    const goneIds = new Set(knownCliIds.filter((sessionId) => isGone(sessionId) && !this.isPinned(sessionId)));
    const stillHiddenIds = this.hiddenCliSessionIds().filter((sessionId) => !isGone(sessionId));
    if (stillHiddenIds.length !== this.hiddenCliSessionIds().length) {
      await this.write(HIDDEN_CLI_SESSIONS_KEY, stillHiddenIds);
    }
    const keptIds = knownCliIds.filter((sessionId) => !goneIds.has(sessionId));
    if (keptIds.length !== this.cliSessionIds().length || goneIds.size > 0) {
      await this.write(CLI_SESSIONS_KEY, keptIds);
    }
    const assignments = this.assignments();
    const hasGoneAssignment = Object.keys(assignments).some((sessionId) => goneIds.has(sessionId));
    if (hasGoneAssignment) {
      await this.write(
        ASSIGNMENTS_KEY,
        Object.fromEntries(Object.entries(assignments).filter(([sessionId]) => !goneIds.has(sessionId))),
      );
    }
    return hasGoneAssignment;
  }

  groupOrder(): GroupRef[] {
    return this.store.get<GroupRef[]>(GROUP_ORDER_KEY) ?? [];
  }

  async setGroupOrder(groupRefs: GroupRef[]): Promise<void> {
    await this.write(GROUP_ORDER_KEY, groupRefs);
  }

  sessionOrder(): string[] {
    return this.store.get<string[]>(SESSION_ORDER_KEY) ?? [];
  }

  async setSessionOrder(sessionIds: string[]): Promise<void> {
    await this.write(SESSION_ORDER_KEY, sessionIds);
  }

  labels(): Record<string, string> {
    return this.store.get<Record<string, string>>(LABELS_KEY) ?? {};
  }

  async setLabel(sessionId: string, label: string): Promise<void> {
    await this.write(LABELS_KEY, { ...this.labels(), [sessionId]: label });
  }

  // The seed for a session's pixel guy: its id, unless the user re-rolled him. A seed follows the row on /clear.
  avatarSeed(sessionId: string): string {
    return this.avatarSeeds()[sessionId] ?? sessionId;
  }

  async setAvatarSeed(sessionId: string, seed: string): Promise<void> {
    await this.write(AVATAR_SEEDS_KEY, { ...this.avatarSeeds(), [sessionId]: seed });
  }

  // A look made in the character maker for a session's guy, in place of his seed's look. The Office checks it.
  avatarLook(sessionId: string): unknown {
    return this.avatarLooks()[sessionId];
  }

  async setAvatarLook(sessionId: string, look: unknown): Promise<void> {
    const { [sessionId]: _old, ...others } = this.avatarLooks();
    await this.write(AVATAR_LOOKS_KEY, look === undefined ? others : { ...others, [sessionId]: look });
  }

  private avatarLooks(): Record<string, unknown> {
    return this.store.get<Record<string, unknown>>(AVATAR_LOOKS_KEY) ?? {};
  }

  private avatarSeeds(): Record<string, string> {
    return this.store.get<Record<string, string>>(AVATAR_SEEDS_KEY) ?? {};
  }

  // A locked title is the user's label; an unlocked one gives way to the analyzer's title.
  titleLocks(): string[] {
    return this.store.get<string[]>(TITLE_LOCKS_KEY) ?? [];
  }

  isTitleLocked(sessionId: string): boolean {
    return this.titleLocks().includes(sessionId);
  }

  async setTitleLocked(sessionId: string, isLocked: boolean): Promise<void> {
    const otherLockedIds = this.titleLocks().filter((lockedId) => lockedId !== sessionId);
    await this.write(TITLE_LOCKS_KEY, isLocked ? [...otherLockedIds, sessionId] : otherLockedIds);
  }

  // A brand-new session has no transcript until Claude writes one, so the registry remembers where it started.
  pendingSessions(): Record<string, PendingSession> {
    return this.store.get<Record<string, PendingSession>>(PENDING_KEY) ?? {};
  }

  async addPendingSession(sessionId: string, pendingSession: PendingSession): Promise<void> {
    await this.write(PENDING_KEY, { ...this.pendingSessions(), [sessionId]: pendingSession });
  }

  // A plain shell has no transcript, so the registry is the only record of it.
  terminalSessions(): Record<string, TerminalSession> {
    return this.store.get<Record<string, TerminalSession>>(TERMINAL_SESSIONS_KEY) ?? {};
  }

  async addTerminalSession(sessionId: string, terminalSession: TerminalSession): Promise<void> {
    await this.write(TERMINAL_SESSIONS_KEY, { ...this.terminalSessions(), [sessionId]: terminalSession });
  }

  async setTerminalShellPid(sessionId: string, shellPid: number | undefined): Promise<void> {
    const terminalSession = this.terminalSessions()[sessionId];
    if (terminalSession !== undefined) {
      await this.write(TERMINAL_SESSIONS_KEY, { ...this.terminalSessions(), [sessionId]: { ...terminalSession, shellPid } });
    }
  }

  // Marks are keyed by link, not by scan, so a rescan keeps them.
  linkMarks(sessionId: string): LinkMarks {
    return this.allLinkMarks()[sessionId] ?? {};
  }

  async setLinkMark(sessionId: string, linkKeys: string[], mark: LinkMark | undefined): Promise<void> {
    const sessionMarks = { ...this.linkMarks(sessionId) };
    for (const linkKey of linkKeys) {
      if (mark === undefined) {
        delete sessionMarks[linkKey];
      } else {
        sessionMarks[linkKey] = mark;
      }
    }
    const { [sessionId]: _previousMarks, ...otherSessionMarks } = this.allLinkMarks();
    const hasMarks = Object.keys(sessionMarks).length > 0;
    await this.write(LINK_MARKS_KEY, hasMarks ? { ...otherSessionMarks, [sessionId]: sessionMarks } : otherSessionMarks);
  }

  // Copies only ticket marks: after /clear the terminal keeps working the same tickets, but other links belong to the old transcript.
  async copyTicketMarks(fromSessionId: string, toSessionId: string): Promise<void> {
    const ticketMarkEntries = Object.entries(this.linkMarks(fromSessionId)).filter(([linkKey]) => linkKey.startsWith("ticket:"));
    if (ticketMarkEntries.length === 0) {
      return;
    }
    const targetMarks = { ...Object.fromEntries(ticketMarkEntries), ...this.linkMarks(toSessionId) };
    await this.write(LINK_MARKS_KEY, { ...this.allLinkMarks(), [toSessionId]: targetMarks });
  }

  workstreamEdits(sessionId: string): WorkstreamEdits {
    return readWorkstreamEdits(this.allWorkstreamEdits()[sessionId]);
  }

  hasStoredWorkstreamEdits(sessionId: string): boolean {
    return this.allWorkstreamEdits()[sessionId] !== undefined;
  }

  async setWorkstreamEdits(sessionId: string, edits: WorkstreamEdits): Promise<void> {
    const { [sessionId]: _previousEdits, ...otherSessionEdits } = this.allWorkstreamEdits();
    await this.write(WORKSTREAM_EDITS_KEY, hasWorkstreamEdits(edits) ? { ...otherSessionEdits, [sessionId]: edits } : otherSessionEdits);
  }

  // The analysis file moves with /clear and fork, so the edits that name its workstreams move too.
  async copyWorkstreamEdits(fromSessionId: string, toSessionId: string): Promise<void> {
    const fromEdits = this.allWorkstreamEdits()[fromSessionId];
    if (fromEdits !== undefined && !this.hasStoredWorkstreamEdits(toSessionId)) {
      await this.write(WORKSTREAM_EDITS_KEY, { ...this.allWorkstreamEdits(), [toSessionId]: fromEdits });
    }
  }

  sessionStatusIds(): Record<string, string> {
    return this.store.get<Record<string, string>>(SESSION_STATUS_KEY) ?? {};
  }

  sessionStatusReasons(): Record<string, string> {
    return this.store.get<Record<string, string>>(SESSION_STATUS_REASON_KEY) ?? {};
  }

  // An undefined status clears it. A reason belongs to one status, so setting any status replaces the old reason.
  async setSessionStatus(sessionIds: string[], statusId: string | undefined, reason?: string): Promise<void> {
    const statusIdBySession = { ...this.sessionStatusIds() };
    const reasonBySession = { ...this.sessionStatusReasons() };
    for (const sessionId of sessionIds) {
      delete reasonBySession[sessionId];
      if (statusId === undefined) {
        delete statusIdBySession[sessionId];
        continue;
      }
      statusIdBySession[sessionId] = statusId;
      if (reason !== undefined && reason !== "") {
        reasonBySession[sessionId] = reason;
      }
    }
    await this.write(SESSION_STATUS_KEY, statusIdBySession);
    await this.write(SESSION_STATUS_REASON_KEY, reasonBySession);
  }

  // Undefined means close-outs were never applied in any window, which the first run needs to know.
  appliedCloseOutIds(): string[] | undefined {
    return this.store.get<string[]>(APPLIED_CLOSE_OUTS_KEY);
  }

  async addAppliedCloseOuts(closeOutIds: string[]): Promise<void> {
    const storedIds = this.appliedCloseOutIds() ?? [];
    await this.write(APPLIED_CLOSE_OUTS_KEY, [...new Set([...storedIds, ...closeOutIds])]);
  }

  readySessionIds(): string[] {
    return this.store.get<string[]>(READY_SESSIONS_KEY) ?? [];
  }

  isReady(sessionId: string): boolean {
    return this.readySessionIds().includes(sessionId);
  }

  // Skips an unchanged list, since every write refreshes the tree.
  async setReadySessionIds(sessionIds: string[]): Promise<void> {
    const storedIds = this.readySessionIds();
    const isUnchanged = storedIds.length === sessionIds.length && storedIds.every((sessionId, index) => sessionId === sessionIds[index]);
    if (!isUnchanged) {
      await this.write(READY_SESSIONS_KEY, sessionIds);
    }
  }

  workspaces(): Workspace[] {
    return withDefaultWorkspace(this.store.get<Workspace[]>(WORKSPACES_KEY) ?? []);
  }

  // A stored id whose workspace was deleted, maybe from another window, falls back to Default.
  activeWorkspaceId(): string {
    const storedId = this.store.get<string>(ACTIVE_WORKSPACE_KEY);
    const isKnown = this.workspaces().some((workspace) => workspace.id === storedId);
    return isKnown && storedId !== undefined ? storedId : DEFAULT_WORKSPACE_ID;
  }

  activeWorkspace(): Workspace {
    return this.workspaces().find((workspace) => workspace.id === this.activeWorkspaceId()) ?? this.workspaces()[0];
  }

  async setActiveWorkspace(workspaceId: string): Promise<void> {
    await this.write(ACTIVE_WORKSPACE_KEY, workspaceId);
  }

  async createWorkspace(name: string, workspaceId: string): Promise<Workspace> {
    const newWorkspace = { id: workspaceId, name };
    await this.write(WORKSPACES_KEY, [...this.workspaces(), newWorkspace]);
    return newWorkspace;
  }

  async renameWorkspace(workspaceId: string, name: string): Promise<void> {
    const renamedWorkspaces = this.workspaces().map((workspace) =>
      workspace.id === workspaceId ? { ...workspace, name } : workspace,
    );
    await this.write(WORKSPACES_KEY, renamedWorkspaces);
  }

  // Its sessions and groups move to Default, so nothing pinned disappears.
  async deleteWorkspace(workspaceId: string): Promise<void> {
    if (workspaceId === DEFAULT_WORKSPACE_ID) {
      return;
    }
    if (this.activeWorkspaceId() === workspaceId) {
      await this.setActiveWorkspace(DEFAULT_WORKSPACE_ID);
    }
    await this.write(SESSION_WORKSPACE_KEY, dropWorkspace(this.sessionWorkspaces(), workspaceId));
    await this.write(GROUP_WORKSPACE_KEY, dropWorkspace(this.groupWorkspaces(), workspaceId));
    const { [workspaceId]: _droppedSnapshot, ...remainingSnapshots } = this.workspaceSnapshots();
    await this.write(WORKSPACE_SNAPSHOTS_KEY, remainingSnapshots);
    await this.write(
      WORKSPACES_KEY,
      this.workspaces().filter((workspace) => workspace.id !== workspaceId),
    );
  }

  async moveToWorkspace(sessionIds: string[], workspaceId: string): Promise<void> {
    await this.write(SESSION_WORKSPACE_KEY, assignWorkspace(this.sessionWorkspaces(), sessionIds, workspaceId));
  }

  // A group takes the sessions assigned to it along.
  async moveGroupToWorkspace(groupId: string, workspaceId: string): Promise<void> {
    const groupRef = userGroupRef(groupId);
    const groupSessionIds = Object.entries(this.assignments())
      .filter(([, assignedRef]) => assignedRef === groupRef)
      .map(([sessionId]) => sessionId);
    await this.write(GROUP_WORKSPACE_KEY, assignWorkspace(this.groupWorkspaces(), [groupId], workspaceId));
    await this.moveToWorkspace(groupSessionIds, workspaceId);
  }

  workspaceSnapshot(workspaceId: string): WorkspaceSnapshot {
    // Snapshots saved before tabs were tracked have no tab fields.
    return { ...EMPTY_WORKSPACE_SNAPSHOT, ...this.workspaceSnapshots()[workspaceId] };
  }

  // The tree doesn't show snapshots, so this write skips the change listeners.
  async setWorkspaceSnapshot(workspaceId: string, snapshot: WorkspaceSnapshot): Promise<void> {
    await this.store.update(WORKSPACE_SNAPSHOTS_KEY, { ...this.workspaceSnapshots(), [workspaceId]: snapshot });
  }

  isGroupCollapsed(groupRef: GroupRef): boolean {
    return (this.store.get<GroupRef[]>(COLLAPSED_GROUPS_KEY) ?? []).includes(groupRef);
  }

  // The tree already shows the new state, so this write skips the change listeners and the refresh it causes.
  async setGroupCollapsed(groupRef: GroupRef, isCollapsed: boolean): Promise<void> {
    const otherGroupRefs = (this.store.get<GroupRef[]>(COLLAPSED_GROUPS_KEY) ?? []).filter((ref) => ref !== groupRef);
    await this.store.update(COLLAPSED_GROUPS_KEY, isCollapsed ? [...otherGroupRefs, groupRef] : otherGroupRefs);
  }

  notifyExternalChange(): void {
    this.changeListeners.forEach((listener) => listener());
  }

  private sessionWorkspaces(): WorkspaceByItem {
    return this.store.get<WorkspaceByItem>(SESSION_WORKSPACE_KEY) ?? {};
  }

  private groupWorkspaces(): WorkspaceByItem {
    return this.store.get<WorkspaceByItem>(GROUP_WORKSPACE_KEY) ?? {};
  }

  private workspaceSnapshots(): Record<string, WorkspaceSnapshot> {
    return this.store.get<Record<string, WorkspaceSnapshot>>(WORKSPACE_SNAPSHOTS_KEY) ?? {};
  }

  private allLinkMarks(): Record<string, LinkMarks> {
    return this.store.get<Record<string, LinkMarks>>(LINK_MARKS_KEY) ?? {};
  }

  private allWorkstreamEdits(): Record<string, unknown> {
    return this.store.get<Record<string, unknown>>(WORKSTREAM_EDITS_KEY) ?? {};
  }

  // /clear and /resume swap the session under a running terminal, so the row moves to the new session in place.
  // Link marks describe the old transcript, so they stay with it.
  async moveSession(fromSessionId: string, toSessionId: string): Promise<void> {
    if (!this.isPinned(fromSessionId)) {
      return;
    }
    if (!this.isPinned(toSessionId)) {
      const swapId = (sessionId: string): string => (sessionId === fromSessionId ? toSessionId : sessionId);
      await this.write(PINNED_KEY, this.pinnedSessionIds().map(swapId));
      await this.write(SESSION_ORDER_KEY, this.sessionOrder().map(swapId));
      await this.write(LABELS_KEY, moveEntry(this.labels(), fromSessionId, toSessionId));
      await this.setTitleLocked(toSessionId, this.isTitleLocked(fromSessionId));
      await this.setTitleLocked(fromSessionId, false);
      await this.write(ASSIGNMENTS_KEY, moveEntry(this.assignments(), fromSessionId, toSessionId));
      await this.write(SESSION_STATUS_KEY, moveEntry(this.sessionStatusIds(), fromSessionId, toSessionId));
      await this.write(SESSION_STATUS_REASON_KEY, moveEntry(this.sessionStatusReasons(), fromSessionId, toSessionId));
      await this.write(SESSION_WORKSPACE_KEY, moveEntry(this.sessionWorkspaces(), fromSessionId, toSessionId));
      const { [fromSessionId]: _movedSeed, ...otherSeeds } = this.avatarSeeds();
      await this.write(AVATAR_SEEDS_KEY, { ...otherSeeds, [toSessionId]: this.avatarSeed(fromSessionId) });
      await this.write(AVATAR_LOOKS_KEY, moveEntry(this.avatarLooks(), fromSessionId, toSessionId));
      const movedSnapshots = Object.fromEntries(
        Object.entries(this.workspaceSnapshots()).map(([workspaceId, snapshot]) => [
          workspaceId,
          { ...snapshot, liveSessionIds: snapshot.liveSessionIds.map(swapId) },
        ]),
      );
      await this.store.update(WORKSPACE_SNAPSHOTS_KEY, movedSnapshots);
    }
    await this.unpin(fromSessionId);
  }

  // For a session whose transcript is gone: drops every field that names it, not only the pin.
  async forgetSessions(sessionIds: string[]): Promise<void> {
    const forgottenIds = new Set(sessionIds);
    const withoutForgotten = <Value>(record: Record<string, Value>): Record<string, Value> =>
      Object.fromEntries(Object.entries(record).filter(([sessionId]) => !forgottenIds.has(sessionId)));
    for (const sessionId of sessionIds) {
      await this.unpin(sessionId);
    }
    await this.write(LABELS_KEY, withoutForgotten(this.labels()));
    await this.write(TITLE_LOCKS_KEY, this.titleLocks().filter((sessionId) => !forgottenIds.has(sessionId)));
    await this.write(ASSIGNMENTS_KEY, withoutForgotten(this.assignments()));
    await this.write(LINK_MARKS_KEY, withoutForgotten(this.allLinkMarks()));
    await this.write(WORKSTREAM_EDITS_KEY, withoutForgotten(this.allWorkstreamEdits()));
    await this.write(SESSION_STATUS_KEY, withoutForgotten(this.sessionStatusIds()));
    await this.write(SESSION_STATUS_REASON_KEY, withoutForgotten(this.sessionStatusReasons()));
    await this.write(AVATAR_SEEDS_KEY, withoutForgotten(this.avatarSeeds()));
    await this.write(AVATAR_LOOKS_KEY, withoutForgotten(this.avatarLooks()));
  }

  private async write(key: string, value: unknown): Promise<void> {
    await this.store.update(key, value);
    this.notifyExternalChange();
  }
}

// The target's old entry is dropped too, so a missing source value (like Default membership) carries over as missing.
function moveEntry<Value>(record: Record<string, Value>, fromKey: string, toKey: string): Record<string, Value> {
  const { [fromKey]: movedValue, [toKey]: _replacedValue, ...otherEntries } = record;
  return movedValue === undefined ? otherEntries : { ...otherEntries, [toKey]: movedValue };
}
