import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PhoneGroup, PhoneSession } from "../src/phoneProtocol";
import { GroupEdit, SnapshotGroup } from "../src/protocol";
import { SidebarGroups, withGroupChange } from "../src/sidebarGroups";
import { Answer, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const TEST_LIMIT_MS = 90_000;
const WORK = "work-id";
const HOME = "home-id";

const GROUPS: SnapshotGroup[] = [
  { groupId: WORK, title: "Work", sessionIds: ["a", "b"] },
  { groupId: HOME, title: "Home", sessionIds: [] },
  { groupId: null, title: "Ungrouped", sessionIds: ["c"] },
];

function shown(groups: SnapshotGroup[]): string[] {
  return groups.map(({ title, sessionIds }) => `${title}: ${sessionIds.join(" ")}`.trim());
}

describe("a change of the groups", () => {
  it("puts a new group first, and can be repeated", () => {
    const change = { kind: "create", groupId: "new", name: "New" } as const;
    const once = withGroupChange(GROUPS, change);
    expect(shown(once)).toEqual(["New:", "Work: a b", "Home:", "Ungrouped: c"]);
    expect(withGroupChange(once, change)).toEqual(once);
  });

  it("moves a session, and drops Ungrouped when it gets empty", () => {
    expect(shown(withGroupChange(GROUPS, { kind: "move", sessionId: "c", groupId: WORK }))).toEqual(["Work: c a b", "Home:"]);
  });

  it("gives a deleted group's sessions to Ungrouped, also when that wasn't there", () => {
    const groups = GROUPS.slice(0, 2);
    expect(shown(withGroupChange(groups, { kind: "delete", groupId: WORK }))).toEqual(["Home:", "Ungrouped: a b"]);
  });

  it("treats a group that is gone as Ungrouped", () => {
    expect(shown(withGroupChange(GROUPS, { kind: "move", sessionId: "a", groupId: "gone" }))).toEqual(["Work: b", "Home:", "Ungrouped: a c"]);
  });

  it("orders the groups it names before the others", () => {
    expect(shown(withGroupChange(GROUPS, { kind: "order", groupIds: [null, HOME] }))).toEqual(["Ungrouped: c", "Home:", "Work: a b"]);
  });
});

describe("the waiting edits of a new Codex session", () => {
  it("wait for its own id, and go when it ended without one", () => {
    const file = path.join(fs.mkdtempSync(path.join(process.env.TEMP ?? "/tmp", "groups-")), "edits.json");
    const launchId = `codex-launch-${randomUUID()}`;
    let currentId: string | undefined = launchId;
    const snapshot = { groups: GROUPS, sessions: [], publisherPid: 1 };
    const groups = new SidebarGroups({ file, snapshot: () => snapshot, programOf: () => "program", currentIdOf: () => currentId, log: () => undefined });
    groups.move(launchId, WORK);
    expect(groups.pendingEdits()).toEqual([]);
    expect(groups.list()[0].sessionIds).toContain(launchId);
    currentId = "thread";
    expect(groups.pendingEdits()).toMatchObject([{ kind: "move", sessionId: "thread", groupId: WORK }]);
    groups.move(launchId, HOME);
    currentId = undefined;
    expect(groups.pendingEdits()).toEqual([]);
  });
});

describe("a move around /clear", () => {
  let currentId: string | undefined;

  function groupsWhere(isRunningHere: boolean): SidebarGroups {
    const file = path.join(fs.mkdtempSync(path.join(process.env.TEMP ?? "/tmp", "groups-")), "edits.json");
    const snapshot = { groups: GROUPS, sessions: [], publisherPid: 1 };
    return new SidebarGroups({ file, snapshot: () => snapshot, programOf: () => (isRunningHere ? "program" : undefined), currentIdOf: () => currentId, log: () => undefined });
  }

  it("goes along with the program that ran then, each time, and stays with its last chat", () => {
    const groups = groupsWhere(true);
    groups.move("before", WORK);
    for (const id of ["after", "after that"]) {
      currentId = id;
      expect(groups.pendingEdits()).toMatchObject([{ sessionId: id }]);
    }
    currentId = undefined;
    expect(groups.pendingEdits()).toMatchObject([{ sessionId: "after that" }]);
  });

  it("stays with the old chat when that one was moved", () => {
    const groups = groupsWhere(false);
    currentId = "after";
    groups.move("before", WORK);
    expect(groups.pendingEdits()).toMatchObject([{ sessionId: "before" }]);
  });

  it("is refused once too many edits wait", () => {
    const groups = groupsWhere(false);
    Array.from({ length: 500 }, (_, index) => groups.create(`Group ${index}`));
    expect(() => groups.create("One more")).toThrow("Too many group changes");
    expect(() => groups.requestedGroup(null)).toThrow("Too many group changes");
  });
});

describe("groups on a phone", () => {
  let rig: PhoneRig;
  let phone: Phone;

  const post = (route: string, body: object): Promise<Answer> => phone.post(route, { requestId: randomUUID(), ...body });
  const list = async (): Promise<{ sessions: PhoneSession[]; groups?: PhoneGroup[] }> => (await phone.get("/v1/sessions")).body;
  const titles = async (): Promise<string[] | undefined> => (await list()).groups?.map(({ title }) => title);
  const waiting = async (): Promise<GroupEdit[]> => (await rig.ask({ type: "list" })).groupEdits ?? [];
  const publish = (groups: SnapshotGroup[]): Promise<unknown> => {
    const sessions = groups.flatMap(({ sessionIds }) => sessionIds).map((sessionId) => ({ sessionId, title: sessionId, state: "suspended" as const, cli: "claude", folder: rig.project }));
    return rig.publish({ groups, sessions });
  };

  beforeEach(async () => {
    rig = await PhoneRig.start();
    phone = await rig.pair();
  });

  afterEach(() => rig.stop());

  it("can be made, renamed, ordered, filled and deleted, and reach the sidebar in that order", async () => {
    await publish(GROUPS);
    const { groupId } = (await post("/v1/groups", { name: " Errands " })).body;
    expect(await titles()).toEqual(["Errands", "Work", "Home", "Ungrouped"]);
    expect((await post(`/v1/groups/${groupId}/rename`, { name: "Chores" })).body).toEqual({});
    expect((await post("/v1/sessions/a/move", { groupId })).body).toEqual({});
    expect((await post("/v1/groups/order", { groupIds: [WORK, groupId] })).body).toEqual({});
    expect((await post(`/v1/groups/${HOME}/delete`, {})).body).toEqual({});
    expect(await titles()).toEqual(["Work", "Chores", "Ungrouped"]);
    expect((await list()).sessions.find(({ sessionId }) => sessionId === "a")).toMatchObject({ group: "Chores", groupId });
    const edits = await waiting();
    expect(edits.map(({ kind }) => kind)).toEqual(["create", "rename", "move", "order", "delete"]);
    await rig.ask({ type: "forgetGroupEdits", editIds: edits.map(({ editId }) => editId) });
    expect(await waiting()).toEqual([]);
    expect(await titles()).toEqual(["Work", "Chores", "Ungrouped"]);
  }, TEST_LIMIT_MS);

  it("keeps the edits over a restart, and tells a connected phone at once", async () => {
    await publish(GROUPS);
    const socket = await phone.live();
    await post("/v1/sessions/c/move", { groupId: HOME });
    await socket.sees("sessions", (event: { sessions: PhoneSession[] }) => event.sessions.some(({ sessionId, groupId }) => sessionId === "c" && groupId === HOME));
    await rig.stopHost();
    await rig.startHost();
    expect(await waiting()).toMatchObject([{ kind: "move", sessionId: "c", groupId: HOME }]);
  }, TEST_LIMIT_MS);

  it("takes a new session, before the sidebar knows it", async () => {
    await publish(GROUPS);
    const { sessionId } = (await post("/v1/sessions", { folder: rig.project, cli: "claude", groupId: HOME })).body;
    await waitUntil(async () => (await list()).sessions.some((session) => session.sessionId === sessionId && session.group === "Home"), "the session in its group");
    const [edit] = await waiting();
    await rig.ask({ type: "forgetGroupEdits", editIds: [edit.editId] });
    expect((await list()).sessions.find((session) => session.sessionId === sessionId)).toMatchObject({ group: "Home", groupId: HOME });
  }, TEST_LIMIT_MS);

  it("refuses what makes no sense", async () => {
    expect((await post("/v1/groups", { name: "Early" })).body.error).toBe("groupsUnknown");
    await rig.publish({ groups: [{ title: "Old", sessionIds: ["a"] }], sessions: [{ sessionId: "a", title: "a", state: "suspended" }] });
    expect((await post("/v1/sessions/a/move", { groupId: null })).body.error).toBe("groupsUnknown");
    expect((await list()).groups).toBeUndefined();
    expect((await post("/v1/groups", { name: "Early" })).body.error).toBe("groupsUnknown");
    await publish(GROUPS);
    expect((await post("/v1/groups", { name: "two\nlines" })).body.error).toBe("badRequest");
    expect((await post("/v1/groups/gone/delete", {})).body.error).toBe("groupGone");
    expect((await post("/v1/sessions/a/move", {})).body.error).toBe("badRequest");
    expect((await post("/v1/sessions/nobody/move", { groupId: WORK })).status).toBe(404);
    expect((await post("/v1/sessions", { folder: rig.project, cli: "claude", groupId: "gone" })).body.error).toBe("groupGone");
    const hosted = (await rig.ask({ type: "list" })).sessions;
    expect(hosted).toEqual([]);
    expect(await waiting()).toEqual([]);
  }, TEST_LIMIT_MS);
});
