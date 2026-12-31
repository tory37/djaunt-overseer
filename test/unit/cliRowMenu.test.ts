import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionContextValue } from "../../src/cliSessions";
import { CommandDependencies, registerCommands } from "../../src/commands";
import { PinnedSession } from "../../src/grouping";
import { LiveSession } from "../../src/liveParse";
import { KeyValueStore, Registry } from "../../src/registry";
import { adoptCliTerminals, startNewCodexSession } from "../../src/terminals";
import { fake, FakeTerminal, window } from "../fakes/vscode";

interface MenuEntry {
  command?: string;
  submenu?: string;
  when: string;
}

const MENU: MenuEntry[] = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")).contributes.menus["view/item/context"];
const CLAUDE_ONLY = ["analyzeSession", "recheckSession", "flagMissedUpdate", "handoffSession", "claude", "pixelGuy"];
const EVERY_ROW = ["moveToWorkspace", "openRepoInScm", "renameSession", "setSessionStatus", "unpinSession"];

function menuOf(state: string, liveKind: string, isTitleLocked = false): string[] {
  const contextValue = sessionContextValue(state, isTitleLocked, liveKind);
  const entries = MENU.filter(({ when }) => {
    const pattern = /viewItem =~ \/(.*?)\/( |$)/.exec(when)?.[1];
    return pattern !== undefined && new RegExp(pattern).test(contextValue);
  });
  return [...new Set(entries.map(({ command, submenu }) => (command ?? submenu!).replace("overseer.", "")))].sort();
}

describe("the right-click menu of a session row", () => {
  it.each(["codex", "antigravity"])("offers a %s row what works for it in each state, and nothing that only Claude has", (kind) => {
    expect(menuOf("running", kind)).toEqual([...EVERY_ROW, "killSession", "suspendSession"].sort());
    expect(menuOf("working", kind)).toEqual([...EVERY_ROW, "killSession", "suspendSession"].sort());
    expect(menuOf("elsewhere", kind)).toEqual([...EVERY_ROW, "resumeSession"].sort());
    expect(menuOf("suspended", kind)).toEqual([...EVERY_ROW, "resumeSession"].sort());
    expect(menuOf("suspended", kind, true)).toContain("unlockTitle");
  });

  it("leaves a Claude row's menu as it was", () => {
    expect(menuOf("running", "interactive")).toEqual([...EVERY_ROW, ...CLAUDE_ONLY, "killSession", "suspendSession"].sort());
    expect(menuOf("suspended", "interactive")).toEqual(
      [...EVERY_ROW, "analyzeSession", "flagMissedUpdate", "killSession", "pixelGuy", "recheckSession", "resumeSession"].sort(),
    );
  });
});

const CODEX_ID = "01a1b2c3-0a1b-7a1b-8a1b-0a1b2c3d4e5f";
let folder: string;
let registry: Registry;
let live: Map<string, LiveSession>;

function memoryStore(): KeyValueStore {
  const values = new Map<string, unknown>();
  return {
    get: <Value>(key: string) => values.get(key) as Value | undefined,
    update: async (key: string, value: unknown) => void values.set(key, value),
  };
}

function codexSession(change: Partial<LiveSession> = {}): LiveSession {
  return { sessionId: CODEX_ID, kind: "codex", status: "idle", cwd: folder, pid: undefined, ...change } as LiveSession;
}

function openTab(): FakeTerminal {
  const tab = new FakeTerminal({ env: { OVERSEER_SESSION_ID: CODEX_ID, OVERSEER_CLI: "codex" } });
  window.terminals.push(tab);
  return tab;
}

async function run(command: string, sessionId = CODEX_ID): Promise<void> {
  const pinned: PinnedSession = { sessionId, meta: undefined, label: undefined, pending: undefined };
  await fake.registered.get(`overseer.${command}`)?.({ kind: "session", pinned, groupRef: "ungrouped" });
}

describe("menu actions on a Codex row", () => {
  beforeEach(() => {
    fake.reset();
    vi.stubEnv("OVERSEER_HOST_DIR", path.join(os.tmpdir(), "overseer-no-host"));
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-menu-"));
    registry = new Registry(memoryStore());
    live = new Map([[CODEX_ID, codexSession()]]);
    registerCommands({
      claudeHome: folder,
      registry,
      sessionViews: [{ selection: [], onDidChangeSelection: () => ({ dispose: () => undefined }) }],
      sessionIndex: { currentSessions: [], refresh: async () => [] },
      liveMonitor: { get: (sessionId: string) => live.get(sessionId), refresh: async () => live, all: () => [...live.values()] },
      pinnedSessions: () => [],
      sessionPreview: { close: () => undefined },
      shownTitle: (sessionId: string) => ({ text: sessionId }),
      adoptCliSessions: async () => void adoptCliTerminals([...live.values()]),
      log: { appendLine: () => undefined },
    } as unknown as CommandDependencies);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it("suspends it by ending its own tab, types nothing, and keeps the row to resume from", async () => {
    const tab = openTab();
    const otherTab = new FakeTerminal({});
    window.terminals.push(otherTab);
    await run("suspendSession");
    expect(window.terminals).toEqual([otherTab]);
    expect(tab.typed).toEqual([]);
    expect(registry.pinnedSessionIds()).toEqual([CODEX_ID]);

    live.clear();
    await run("resumeSession");
    expect(fake.errors).toEqual([]);
    expect(fake.createdTerminals).toEqual([expect.objectContaining({ cwd: folder, env: expect.objectContaining({ OVERSEER_SESSION_ID: CODEX_ID }) })]);
  });

  it("asks before it suspends a session in mid-turn", async () => {
    live.set(CODEX_ID, codexSession({ status: "busy" }));
    openTab();
    await run("suspendSession");
    expect(fake.warned).toEqual([expect.not.stringContaining("Claude")]);
    expect(window.terminals).toHaveLength(1);
  });

  it("kills only a session that runs in Overseer", async () => {
    await run("killSession");
    expect(fake.shown).toEqual([expect.stringContaining("doesn't run")]);
    expect(registry.hiddenCliSessionIds()).toEqual([]);
    openTab();
    await run("killSession");
    expect(window.terminals).toEqual([]);
    expect(registry.hiddenCliSessionIds()).toEqual([CODEX_ID]);
  });

  it("removes the row of a session that is still live, until the session is gone", async () => {
    await run("unpinSession");
    expect(registry.hiddenCliSessionIds()).toEqual([CODEX_ID]);
    await registry.pruneCliAssignments([CODEX_ID], () => false);
    expect(registry.hiddenCliSessionIds()).toEqual([CODEX_ID]);
    await registry.pruneCliAssignments([], () => false);
    expect(registry.hiddenCliSessionIds()).toEqual([]);
  });

  it("moves an unpinned live row to the workspace the user picks", async () => {
    const { id } = await registry.createWorkspace("After hours", "w2");
    vi.spyOn(window, "showQuickPick").mockImplementationOnce((async (items: { workspaceId?: string }[]) => items[0]) as never);
    await run("moveToWorkspace");
    expect(registry.pinnedSessionIdsInWorkspace(id)).toEqual([CODEX_ID]);
  });

  it("opens the git repo of the session's folder", async () => {
    fs.mkdirSync(path.join(folder, ".git"));
    await run("openRepoInScm");
    expect(fake.shown).toEqual([]);
    expect(fake.commands.map(({ command }) => command)).toContain("git.openRepository");
  });

  it("says that it can't tell, and ends nothing, when a running launch may show the chat", async () => {
    startNewCodexSession(folder, undefined, undefined, { appendLine: () => undefined } as never);
    const hexTime = (Date.now() + 22 * 60_000).toString(16).padStart(12, "0");
    const lateId = `${hexTime.slice(0, 8)}-${hexTime.slice(8)}-7a1b-8a1b-0a1b2c3d4e5f`;
    live = new Map([[lateId, codexSession({ sessionId: lateId })]]);
    for (const command of ["killSession", "suspendSession"]) {
      fake.shown = [];
      await run(command, lateId);
      expect(fake.shown).toEqual([expect.stringContaining("can't tell which of its terminals")]);
    }
    expect(window.terminals).toHaveLength(1);
    expect(registry.hiddenCliSessionIds()).toEqual([]);
  });

  it("asks before it starts a second program when a running launch may already show the chat", async () => {
    startNewCodexSession(folder, undefined, undefined, { appendLine: () => undefined } as never);
    const hexTime = (Date.now() + 22 * 60_000).toString(16).padStart(12, "0");
    const lateId = `${hexTime.slice(0, 8)}-${hexTime.slice(8)}-7a1b-8a1b-0a1b2c3d4e5f`;
    live = new Map([[lateId, codexSession({ sessionId: lateId })]]);
    await run("resumeSession", lateId);
    expect(fake.warned).toEqual([expect.stringContaining("already runs")]);
    expect(fake.createdTerminals).toHaveLength(1);
    fake.warningAnswer = "Resume Anyway";
    await run("resumeSession", lateId);
    expect(fake.createdTerminals).toHaveLength(2);
  });
});
