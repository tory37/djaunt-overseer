import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupEdit, TakeOverNotice } from "../../host/src/protocol";
import { CANCEL_TAKE_OVER_COMMAND, TakeOverWatcher } from "../../src/takeOverWatcher";
import { fake, window } from "../fakes/vscode";

const host = vi.hoisted(() => ({
  notices: [] as unknown[] | undefined,
  removedSessionIds: [] as string[],
  groupEdits: [] as unknown[],
  steps: [] as string[],
  clientPids: [] as number[],
  asked: [] as unknown[],
  replaced: [] as unknown[][],
  isMobileOn: true,
  isRemovingBroken: false,
  isEditingBroken: false,
}));

vi.mock("../../src/hostedSessions", () => ({
  readPhoneChanges: async () => host.notices && { takeOvers: host.notices, removedSessionIds: host.removedSessionIds, groupEdits: host.groupEdits },
  hostedSession: () => ({ clientPids: host.clientPids }),
  askHost: async (request: { type: string }) => {
    host.asked.push(request);
    host.steps.push(request.type);
  },
}));
vi.mock("../../src/hostLaunch", () => ({ isMobileOn: () => host.isMobileOn }));
vi.mock("../../src/terminals", () => ({
  replaceTakenOverTab: async (...args: unknown[]) => {
    host.replaced.push(args);
    return {};
  },
}));

const OLD_TAB_PID = 700;
const WAITING: TakeOverNotice = { sessionId: "one", title: "Fix the build", stage: "waiting", endsAtMs: 5, launchPids: [900, OLD_TAB_PID] };
const DONE: TakeOverNotice = { ...WAITING, stage: "done", endsAtMs: undefined };

let watcher: TakeOverWatcher;

async function start(terminalPids: number[]): Promise<void> {
  window.terminals = terminalPids.map((pid) => ({ processId: Promise.resolve(pid) }));
  watcher = new TakeOverWatcher(() => undefined, async (sessionIds) => {
    host.steps.push(`remove ${sessionIds.join(" ")}`);
    if (host.isRemovingBroken) {
      throw new Error("broken");
    }
  }, async (edits) => {
    host.steps.push(`edit ${edits.map(({ kind }) => kind).join(" ")}`);
    if (host.isEditingBroken) {
      throw new Error("broken");
    }
  });
  await watcher.check();
}

async function checkWith(...notices: TakeOverNotice[]): Promise<void> {
  host.notices = notices;
  await watcher.check();
}

beforeEach(() => {
  fake.reset();
  Object.assign(host, { notices: [], removedSessionIds: [], groupEdits: [], steps: [], clientPids: [], asked: [], replaced: [], isMobileOn: true, isRemovingBroken: false, isEditingBroken: false });
});

afterEach(() => watcher.dispose());

describe("a session removed on the phone", () => {
  it("leaves the sidebar before the host forgets it", async () => {
    await start([]);
    host.removedSessionIds = ["one", "two"];
    await watcher.check();
    expect(host.steps).toEqual(["remove one two", "forgetRemoved"]);
    expect(host.asked).toEqual([{ type: "forgetRemoved", sessionIds: ["one", "two"] }]);
  });

  it("is tried again when the sidebar couldn't remove it", async () => {
    await start([]);
    Object.assign(host, { removedSessionIds: ["one"], isRemovingBroken: true });
    await watcher.check();
    expect(host.asked).toEqual([]);
  });
});

describe("a group edited on the phone", () => {
  it("changes in the sidebar before the host forgets the edit", async () => {
    await start([]);
    const edits: GroupEdit[] = [{ editId: "1", kind: "create", groupId: "g", name: "Work" }, { editId: "2", kind: "delete", groupId: "h" }];
    host.groupEdits = edits;
    await watcher.check();
    expect(host.steps).toEqual(["edit create delete", "forgetGroupEdits"]);
    expect(host.asked).toEqual([{ type: "forgetGroupEdits", editIds: ["1", "2"] }]);
  });
});

it("does the phone's other changes when one kind fails", async () => {
  await start([]);
  Object.assign(host, { groupEdits: [{ editId: "1", kind: "delete", groupId: "h" }], removedSessionIds: ["one"], isEditingBroken: true });
  await checkWith(WAITING);
  expect(host.steps).toEqual(["edit delete", "remove one", "forgetRemoved"]);
  expect(fake.statusBarItems[0].isShown).toBe(true);
});

describe("a wait", () => {
  it("shows in the status bar, and is cancelled there without another message", async () => {
    await start([OLD_TAB_PID]);
    const [item] = fake.statusBarItems;
    expect(item.isShown).toBe(false);
    await checkWith(WAITING);
    expect(item).toMatchObject({ isShown: true, text: '$(watch) Your phone waits for "Fix the build"', command: CANCEL_TAKE_OVER_COMMAND });
    await fake.registered.get(CANCEL_TAKE_OVER_COMMAND)?.();
    expect(host.asked).toEqual([{ type: "cancelTakeOver", sessionId: "one" }]);
    await checkWith({ ...WAITING, stage: "failed", message: "The wait was cancelled." });
    expect(item.isShown).toBe(false);
    expect(fake.warned).toEqual([]);
  });

  it("keeps showing while the host is slow to answer, and goes when the switch is off", async () => {
    await start([]);
    await checkWith(WAITING);
    host.notices = undefined;
    await watcher.check();
    expect(fake.statusBarItems[0].isShown).toBe(true);
    host.isMobileOn = false;
    await watcher.check();
    expect(fake.statusBarItems[0].isShown).toBe(false);
  });
});

describe("a finished take over", () => {
  it("opens the hosted tab once in the window that had the old tab, also when that tab closed already", async () => {
    await start([OLD_TAB_PID]);
    window.terminals = [];
    await checkWith(DONE);
    await checkWith(DONE);
    expect(host.replaced).toEqual([["one", "Fix the build", DONE.launchPids]]);
    expect(fake.shown).toHaveLength(1);
    expect(fake.shown[0]).toContain('your phone took over "Fix the build"');
  });

  it("opens in the sidebar's window after a moment when Claude ran outside VS Code", async () => {
    await start([1]);
    const fromTerminal = { ...DONE, windowPid: process.pid };
    await checkWith(fromTerminal);
    await checkWith(fromTerminal);
    expect(host.replaced).toEqual([]);
    await checkWith(fromTerminal);
    await checkWith(fromTerminal);
    expect(host.replaced).toHaveLength(1);
  });

  it("stays out of windows that have nothing to do with it, or when a tab shows it already", async () => {
    await start([1]);
    for (let check = 0; check < 4; check++) {
      await checkWith({ ...DONE, windowPid: process.pid + 1 });
    }
    host.clientPids = [5];
    await checkWith();
    for (let check = 0; check < 4; check++) {
      await checkWith({ ...DONE, windowPid: process.pid });
    }
    expect(host.replaced).toEqual([]);
    expect(fake.shown).toEqual([]);
  });

  it("is old news to a window that opens later", async () => {
    host.notices = [DONE];
    await start([OLD_TAB_PID]);
    await checkWith(DONE);
    expect(host.replaced).toEqual([]);
  });

  it("says what went wrong, without a box that blocks", async () => {
    await start([OLD_TAB_PID]);
    await checkWith({ ...DONE, stage: "failed", message: "The session is suspended." });
    await checkWith({ ...DONE, stage: "failed", message: "The session is suspended." });
    expect(fake.warned).toEqual(['Overseer Mobile: your phone couldn\'t take over "Fix the build". The session is suspended.']);
    expect(host.replaced).toEqual([]);
  });
});
