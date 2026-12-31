import { displayTitle, SessionMeta } from "./indexer";
import {
  GroupRef,
  PendingSession,
  TerminalSession,
  UNGROUPED_REF,
  UserGroup,
  userGroupRef,
} from "./registry";
import { sortBySavedOrder } from "./reorder";
import { shownSessionTitle } from "./sessionTitle";

export type GroupKind = "user" | "ungrouped";

export type SessionSection = "claude" | "terminal";

export interface PinnedSession {
  sessionId: string;
  meta: SessionMeta | undefined;
  label: string | undefined;
  analyzerTitle?: string;
  parentSessionId?: string;
  children?: PinnedSession[];
  isTitleLocked?: boolean;
  pending: PendingSession | undefined;
  terminal?: TerminalSession;
}

const SHORT_ID_LENGTH = 8;

export function pinnedSessionTitle(pinned: PinnedSession): string {
  const shownTitle = shownSessionTitle({
    label: pinned.label,
    isLocked: pinned.isTitleLocked === true,
    analyzerTitle: pinned.analyzerTitle,
    indexedTitle: pinned.meta === undefined ? undefined : displayTitle(pinned.meta),
  });
  if (shownTitle !== undefined) {
    return shownTitle.text;
  }
  if (pinned.terminal !== undefined) {
    return "Terminal";
  }
  return pinned.pending !== undefined ? "New session" : `Session ${pinned.sessionId.slice(0, SHORT_ID_LENGTH)}`;
}

export interface SessionGroup {
  ref: GroupRef;
  kind: GroupKind;
  label: string;
  sessions: PinnedSession[];
}

export interface GroupingInput {
  pinnedSessionIds: string[];
  sessionsById: Map<string, SessionMeta>;
  userGroups: UserGroup[];
  assignments: Record<string, GroupRef>;
  labels: Record<string, string>;
  analyzerTitles?: Record<string, string>;
  parentSessionIds?: Map<string, string | undefined>;
  titleLocks?: string[];
  pendingSessions: Record<string, PendingSession>;
  terminalSessions?: Record<string, TerminalSession>;
  groupOrder: GroupRef[];
  sessionOrder: string[];
}

export function buildGroups(input: GroupingInput): SessionGroup[] {
  const userGroupRefs = new Set(input.userGroups.map((group) => userGroupRef(group.id)));
  const titleLockedIds = new Set(input.titleLocks ?? []);
  const sessionsByRef = new Map<GroupRef, PinnedSession[]>();

  for (const sessionId of input.pinnedSessionIds) {
    const meta = input.sessionsById.get(sessionId);
    const pinnedSession: PinnedSession = {
      sessionId,
      meta,
      label: input.labels[sessionId],
      analyzerTitle: input.analyzerTitles?.[sessionId],
      isTitleLocked: titleLockedIds.has(sessionId),
      // The registry keeps a pending entry after the transcript appears, so a transcript ends pending.
      pending: meta === undefined ? input.pendingSessions[sessionId] : undefined,
      terminal: input.terminalSessions?.[sessionId],
    };
    const groupRef = resolveGroupRef(input.assignments[sessionId], userGroupRefs);
    const parentId = input.parentSessionIds?.get(sessionId);
    if (parentId !== undefined && input.assignments[sessionId] === undefined) {
      pinnedSession.parentSessionId = parentId;
    }
    const groupSessions = sessionsByRef.get(groupRef) ?? [];
    groupSessions.push(pinnedSession);
    sessionsByRef.set(groupRef, groupSessions);
  }
  sessionsByRef.forEach((groupSessions, groupRef) => {
    const sessionsByRecency = [...groupSessions].sort(byMostRecentActivity);
    sessionsByRef.set(groupRef, sortBySavedOrder(sessionsByRecency, input.sessionOrder, (pinned) => pinned.sessionId));
  });

  const userGroups: SessionGroup[] = input.userGroups.map((group) => ({
    ref: userGroupRef(group.id),
    kind: "user",
    label: group.name,
    sessions: sessionsByRef.get(userGroupRef(group.id)) ?? [],
  }));
  const ungroupedSessions = sessionsByRef.get(UNGROUPED_REF) ?? [];
  const ungroupedGroups: SessionGroup[] =
    ungroupedSessions.length > 0
      ? [{ ref: UNGROUPED_REF, kind: "ungrouped", label: "Ungrouped", sessions: ungroupedSessions }]
      : [];

  return sortBySavedOrder([...userGroups, ...ungroupedGroups], input.groupOrder, (group) => group.ref);
}

export const SUBAGENTS_REF = "subagents";

// Keep the flat membership for group commands and sync. Only the tree owns the child lists.
export function nestSubagents(groups: SessionGroup[]): SessionGroup[] {
  const rows = new Map<string, PinnedSession>();
  for (const group of groups) {
    for (const row of group.sessions) {
      rows.set(row.sessionId, { ...row });
    }
  }
  const orphans: PinnedSession[] = [];
  const displayed: SessionGroup[] = [];
  for (const group of groups) {
    const roots: PinnedSession[] = [];
    for (const { sessionId } of group.sessions) {
      const row = rows.get(sessionId)!;
      if (row.parentSessionId === undefined) {
        roots.push(row);
        continue;
      }
      const parent = rows.get(row.parentSessionId);
      const seen = new Set([sessionId]);
      let ancestor = parent;
      while (ancestor !== undefined && !seen.has(ancestor.sessionId)) {
        seen.add(ancestor.sessionId);
        ancestor = ancestor.parentSessionId === undefined ? undefined : rows.get(ancestor.parentSessionId);
      }
      if (parent === undefined || ancestor !== undefined) {
        delete row.parentSessionId;
        orphans.push(row);
      } else {
        (parent.children ??= []).push(row);
      }
    }
    if (roots.length > 0 || group.kind === "user") {
      displayed.push({ ...group, sessions: roots });
    }
  }
  if (orphans.length > 0) {
    displayed.push({ ref: SUBAGENTS_REF, kind: "ungrouped", label: "Subagents", sessions: orphans });
  }
  return displayed;
}

// Only the Sessions view keeps empty user groups; the Terminals view lists the groups that hold a terminal.
export function buildSectionGroups(input: GroupingInput, section: SessionSection): SessionGroup[] {
  const terminalSessions = input.terminalSessions ?? {};
  const wantsTerminals = section === "terminal";
  const sectionSessionIds = input.pinnedSessionIds.filter(
    (sessionId) => (terminalSessions[sessionId] !== undefined) === wantsTerminals,
  );
  const sectionGroups = buildGroups({ ...input, pinnedSessionIds: sectionSessionIds });
  return wantsTerminals ? sectionGroups.filter((group) => group.sessions.length > 0) : sectionGroups;
}

// A deleted user group or an old ticket group ref from an earlier version falls back to Ungrouped.
function resolveGroupRef(assignedRef: GroupRef | undefined, userGroupRefs: Set<GroupRef>): GroupRef {
  return assignedRef !== undefined && userGroupRefs.has(assignedRef) ? assignedRef : UNGROUPED_REF;
}

function byMostRecentActivity(left: PinnedSession, right: PinnedSession): number {
  return lastActivityMs(right) - lastActivityMs(left);
}

export function lastActivityMs(pinned: PinnedSession): number {
  return pinned.meta?.lastActivityMs ?? pinned.pending?.createdAtMs ?? pinned.terminal?.createdAtMs ?? 0;
}
