import { randomUUID } from "crypto";
import * as fs from "fs";
import { isCliLaunchId } from "../../src/cliProgram";
import { PublishedSnapshot, writePrivateJson } from "./hostFiles";
import { PhoneError, PhoneGroup } from "./phoneProtocol";
import { GroupChange, GroupEdit, isGroupEdit, SnapshotGroup } from "./protocol";

const MAX_NAME_CHARS = 100;
const MAX_WAITING_EDITS = 500;
const CONTROL_CHARACTER = /[\x00-\x1f\x7f-\x9f]/;
const UNGROUPED_TITLE = "Ungrouped";

export interface SidebarGroupsOptions {
  file: string;
  snapshot: () => PublishedSnapshot | undefined;
  // The hosted program that shows this session now, under a name that no other program ever gets.
  programOf: (sessionId: string) => string | undefined;
  // The session it shows now, or undefined once it ended.
  currentIdOf: (program: string) => string | undefined;
  log: (message: string) => void;
}

// Safe to repeat: the sidebar can have applied an edit, and published that, before the host forgets it.
export function withGroupChange(groups: SnapshotGroup[], change: GroupChange): SnapshotGroup[] {
  switch (change.kind) {
    case "create": {
      const isThere = groups.some(({ groupId }) => groupId === change.groupId);
      return isThere ? groups : [{ groupId: change.groupId, title: change.name, sessionIds: [] }, ...groups];
    }
    case "rename":
      return groups.map((group) => (group.groupId === change.groupId ? { ...group, title: change.name } : group));
    case "delete": {
      const orphanIds = groups.find(({ groupId }) => groupId === change.groupId)?.sessionIds ?? [];
      const others = groups.filter(({ groupId }) => groupId !== change.groupId);
      return orphanIds.reduceRight((moved, sessionId) => withSessionIn(moved, sessionId, null), others);
    }
    case "move":
      return withSessionIn(groups, change.sessionId, change.groupId);
    case "order": {
      const named = change.groupIds.flatMap((id) => groups.filter(({ groupId }) => groupId === id));
      return [...named, ...groups.filter((group) => !named.includes(group))];
    }
  }
}

// Like the sidebar, which has no empty Ungrouped, and shows a session of a deleted group there.
function withSessionIn(groups: SnapshotGroup[], sessionId: string, wantedId: string | null): SnapshotGroup[] {
  const targetId = groups.some(({ groupId }) => groupId === wantedId) ? wantedId : null;
  if (groups.some((group) => group.groupId === targetId && group.sessionIds.includes(sessionId))) {
    return groups;
  }
  const hasTarget = groups.some(({ groupId }) => groupId === targetId);
  const targets = hasTarget ? groups : [...groups, { groupId: null, title: UNGROUPED_TITLE, sessionIds: [] }];
  return targets
    .map((group) => {
      const otherIds = group.sessionIds.filter((id) => id !== sessionId);
      return { ...group, sessionIds: group.groupId === targetId ? [sessionId, ...otherIds] : otherIds };
    })
    .filter(({ groupId, sessionIds }) => groupId !== null || sessionIds.length > 0);
}

// A later edit of the same kind to the same thing makes the earlier one pointless.
function isSuperseded(earlier: GroupChange, later: GroupChange): boolean {
  if (later.kind === "move") {
    const isSameProgram = earlier.kind === "move" && earlier.program !== undefined && earlier.program === later.program;
    return isSameProgram || (earlier.kind === "move" && earlier.sessionId === later.sessionId);
  }
  if (later.kind === "rename") {
    return earlier.kind === "rename" && earlier.groupId === later.groupId;
  }
  return later.kind === "order" && earlier.kind === "order";
}

function groupNameFrom(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name === "" || name.length > MAX_NAME_CHARS || CONTROL_CHARACTER.test(name)) {
    throw new PhoneError("badRequest", `A group's name is one line of up to ${MAX_NAME_CHARS} characters`);
  }
  return name;
}

// The groups are VS Code's, which can be closed now. A phone's edits show here at once, and wait until VS Code has made them too.
export class SidebarGroups {
  private edits: GroupEdit[];

  constructor(private readonly options: SidebarGroupsOptions) {
    this.edits = readEdits(options.file);
  }

  // With the phone's edits. The groups have no ids when an older Overseer published them.
  list(): SnapshotGroup[] {
    return this.edits.reduce(withGroupChange, this.options.snapshot()?.groups ?? []);
  }

  // Undefined while the sidebar's groups aren't known, and then they can't be edited.
  describe(): PhoneGroup[] | undefined {
    if (this.options.snapshot()?.groups.every(({ groupId }) => groupId !== undefined) !== true) {
      return undefined;
    }
    return this.list().map(({ groupId, title }) => ({ groupId: groupId ?? null, title }));
  }

  create(name: unknown): string {
    const groupName = groupNameFrom(name);
    this.requireGroups();
    const groupId = randomUUID();
    this.add({ kind: "create", groupId, name: groupName });
    return groupId;
  }

  rename(groupId: string, name: unknown): void {
    const groupName = groupNameFrom(name);
    this.requireGroup(groupId);
    this.add({ kind: "rename", groupId, name: groupName });
  }

  delete(groupId: string): void {
    this.requireGroup(groupId);
    this.add({ kind: "delete", groupId });
  }

  order(groupIds: unknown): void {
    if (!Array.isArray(groupIds) || !groupIds.every((id) => id === null || typeof id === "string")) {
      throw new PhoneError("badRequest", "An order is a list of group ids");
    }
    const knownIds = this.requireGroups().map(({ groupId }) => groupId);
    this.add({ kind: "order", groupIds: knownIds.filter((id) => groupIds.includes(id)).sort((left, right) => groupIds.indexOf(left) - groupIds.indexOf(right)) });
  }

  // null is Ungrouped. The caller checks the session.
  move(sessionId: string, groupId: string | null): void {
    const program = this.options.programOf(sessionId);
    this.add({ kind: "move", sessionId, groupId, ...(program === undefined ? {} : { program }) });
  }

  requestedGroup(value: unknown): string | null {
    if (value !== null && typeof value !== "string") {
      throw new PhoneError("badRequest", "A group is named by its id, and Ungrouped by null");
    }
    if (value === null) {
      this.requireGroups();
    } else {
      this.requireGroup(value);
    }
    return value;
  }

  // A new Codex or Antigravity session gets its own id later, and /clear gives a Claude session another one. The chat from
  // before the /clear keeps its own row, and its edits.
  followSessions(): void {
    const followed = this.edits.flatMap((edit): GroupEdit[] => {
      if (edit.kind !== "move") {
        return [edit];
      }
      const currentId = edit.program === undefined ? undefined : this.options.currentIdOf(edit.program);
      const hasNoChat = currentId === undefined && isCliLaunchId(edit.sessionId);
      return hasNoChat ? [] : [{ ...edit, sessionId: currentId ?? edit.sessionId }];
    });
    if (JSON.stringify(followed) !== JSON.stringify(this.edits)) {
      this.save(followed);
    }
  }

  // VS Code doesn't know a launch id, so that session's edit waits for its own id.
  pendingEdits(): GroupEdit[] {
    this.followSessions();
    return this.edits.filter((edit) => edit.kind !== "move" || !isCliLaunchId(edit.sessionId));
  }

  // The sidebar's next snapshot comes a moment later, so what it has made goes into the one that is here.
  forget(editIds: string[], saveGroups: (groups: SnapshotGroup[]) => void): void {
    const made = this.edits.filter(({ editId }) => editIds.includes(editId));
    if (made.length > 0) {
      saveGroups(made.reduce(withGroupChange, this.options.snapshot()?.groups ?? []));
      this.save(this.edits.filter((edit) => !made.includes(edit)));
    }
  }

  private requireGroups(): PhoneGroup[] {
    const groups = this.describe();
    if (groups === undefined) {
      throw new PhoneError("groupsUnknown", "Open VS Code on the computer once, so Overseer knows its groups");
    }
    if (this.edits.length >= MAX_WAITING_EDITS) {
      throw new PhoneError("tooManyRequests", "Too many group changes wait for VS Code. Open it on the computer first.");
    }
    return groups;
  }

  private requireGroup(groupId: string): void {
    if (!this.requireGroups().some((group) => group.groupId === groupId)) {
      throw new PhoneError("groupGone", "That group is gone");
    }
  }

  private add(change: GroupChange): void {
    const edit: GroupEdit = { ...change, editId: randomUUID() };
    this.save([...this.edits.filter((earlier) => !isSuperseded(earlier, edit)), edit]);
  }

  // An edit that can't be written still holds until the host stops.
  private save(edits: GroupEdit[]): void {
    this.edits = edits;
    try {
      writePrivateJson(this.options.file, edits);
    } catch (error) {
      this.options.log(`the group edits could not be saved: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }
}

function readEdits(file: string): GroupEdit[] {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(saved) ? saved.filter(isGroupEdit) : [];
  } catch {
    return [];
  }
}
