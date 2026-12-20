import { beforeEach, describe, expect, it } from "vitest";
import { SnapshotGroup, GroupChange } from "../../host/src/protocol";
import { withGroupChange } from "../../host/src/sidebarGroups";
import { buildGroups } from "../../src/grouping";
import { applyGroupEdits } from "../../src/phoneGroupEdits";
import { Registry, userGroupIdOf, userGroupRef } from "../../src/registry";

let registry: Registry;

function sidebar(): SnapshotGroup[] {
  const groups = buildGroups({
    pinnedSessionIds: registry.pinnedSessionIds(),
    sessionsById: new Map(),
    userGroups: registry.userGroups(),
    assignments: registry.assignments(),
    labels: {},
    pendingSessions: {},
    groupOrder: registry.groupOrder(),
    sessionOrder: registry.sessionOrder(),
  });
  return groups.map(({ ref, label, sessions }) => ({ title: label, sessionIds: sessions.map(({ sessionId }) => sessionId), groupId: userGroupIdOf(ref) ?? null }));
}

function apply(...changes: GroupChange[]): Promise<void> {
  const shownRefs = (): string[] => sidebar().map(({ groupId }) => (groupId === null ? "ungrouped" : userGroupRef(groupId ?? "")));
  return applyGroupEdits(registry, shownRefs, changes.map((change, index) => ({ ...change, editId: String(index) })));
}

beforeEach(async () => {
  const values = new Map<string, unknown>();
  registry = new Registry({
    get: <Value>(key: string) => values.get(key) as Value | undefined,
    update: async (key, value) => void values.set(key, value),
  });
  await registry.createGroup("Work", "work");
  await registry.createGroup("Home", "home");
  for (const sessionId of ["a", "b", "c"]) {
    await registry.pin(sessionId);
  }
  await registry.assign(["a", "b"], userGroupRef("work"));
  await registry.setSessionOrder(["a", "b", "c"]);
});

describe("a phone's group edits", () => {
  it.each<[string, GroupChange[]]>([
    ["a new group", [{ kind: "create", groupId: "new", name: "New" }]],
    ["two new groups", [{ kind: "create", groupId: "one", name: "One" }, { kind: "create", groupId: "two", name: "Two" }]],
    ["a new name", [{ kind: "rename", groupId: "home", name: "House" }]],
    ["a session in a new group", [{ kind: "create", groupId: "new", name: "New" }, { kind: "move", sessionId: "c", groupId: "new" }]],
    ["a session in a group with others", [{ kind: "move", sessionId: "c", groupId: "work" }]],
    ["a session out of its group", [{ kind: "move", sessionId: "b", groupId: null }]],
    ["a deleted group", [{ kind: "delete", groupId: "work" }]],
    ["another order", [{ kind: "order", groupIds: [null, "home", "work"] }]],
  ])("give the sidebar what the phone already shows: %s", async (_name, changes) => {
    const onPhone = changes.reduce(withGroupChange, sidebar());
    await apply(...changes);
    const byId = (groups: SnapshotGroup[]): object[] => groups.map((group) => ({ ...group, sessionIds: [...group.sessionIds].sort() }));
    expect(byId(sidebar())).toEqual(byId(onPhone));
    const once = sidebar();
    await apply(...changes);
    expect(sidebar()).toEqual(once);
  });

  it("put a moved session first in its group", async () => {
    await apply({ kind: "move", sessionId: "c", groupId: "work" });
    expect(sidebar()[0]).toMatchObject({ title: "Work", sessionIds: ["c", "a", "b"] });
  });
});
