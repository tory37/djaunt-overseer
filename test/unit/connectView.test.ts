import { describe, expect, it } from "vitest";
import { ACTIVE_WINDOW_MS, STALE_THREAD_MS } from "../../src/commsModel";
import {
  clockTime,
  connectViewState,
  ConnectViewInput,
  MAX_SWITCHBOARD_SESSIONS,
  splitMessage,
  stateTone,
  stopCheck,
  stopSlashCommand,
  switchboardNodes,
  threadRequester,
} from "../../src/connectView";
import { parseThreadLog } from "../../src/inboxThreads";
import { LiveSession } from "../../src/liveParse";
import { commsModel, liveSession, message, MINUTE_MS, NOW_MS, PEER, RELEASE, send, thread } from "./commsFixtures";

function viewState(changes: Partial<ConnectViewInput> & { model: ConnectViewInput["model"] }) {
  return connectViewState({ liveSessions: [RELEASE, PEER], isHookInstalled: true, nowMs: NOW_MS, ...changes });
}

describe("stateTone", () => {
  it("maps each state to its chart color tone, and closed or plain states to muted", () => {
    expect(["WORKING", "INPUT_REQUIRED", "BLOCKED", "DONE", "DECLINED", "STOPPED", "MESSAGE"].map((state) => stateTone(state as never))).toEqual([
      "working",
      "input",
      "blocked",
      "done",
      "message",
      "message",
      "message",
    ]);
  });
});

describe("connectViewState", () => {
  it("is empty with no conversations or threads, and offers the hook install only when the hook is missing", () => {
    expect(viewState({ model: commsModel({}) })).toMatchObject({ isEmpty: true, showsInstallHook: false, threads: [], feed: [], edges: [] });
    expect(viewState({ model: commsModel({}), isHookInstalled: false }).showsInstallHook).toBe(true);
  });

  it("draws one edge per active conversation, toned by state and flagged on a mode mismatch", () => {
    const model = commsModel({
      sends: [
        send("sid-release", "p1", NOW_MS - 2 * MINUTE_MS, { fromPermissionMode: "auto" }),
        send("sid-p1", "release", NOW_MS - MINUTE_MS, { fromPermissionMode: "default" }),
      ],
    });
    const state = viewState({ model });
    expect(state.edges).toEqual([
      { conversationId: "sid-p1|sid-release", fromKey: "sid-p1", toKey: "sid-release", tone: "message", isModeMismatch: true },
    ]);
    expect(state.activeConversationCount).toBe(1);
    expect(state.nodes.every((node) => node.isLinked)).toBe(true);
  });

  it("draws no edge for a conversation that has gone quiet", () => {
    const model = commsModel({ sends: [send("sid-release", "p1", NOW_MS - ACTIVE_WINDOW_MS - MINUTE_MS)] });
    const state = viewState({ model });
    expect(state.edges).toEqual([]);
    expect(state.nodes.map((node) => [node.name, node.isLinked])).toEqual([
      ["p1", false],
      ["release", false],
    ]);
  });

  it("builds thread rows with count, age, requester to peer, last progress, and whether it can stop", () => {
    const model = commsModel({
      threads: [
        thread("token-shape", "WORKING", NOW_MS - 4 * MINUTE_MS, [
          message(1, "release", "p1", "WORKING", NOW_MS - 6 * MINUTE_MS, "thread opened"),
          message(2, "p1", "release", "WORKING", NOW_MS - 4 * MINUTE_MS, "schema sent"),
        ]),
      ],
    });
    expect(viewState({ model }).threads).toEqual([
      {
        id: "token-shape",
        tone: "working",
        stateLabel: "WORKING",
        metaText: "2 · 4m",
        fromName: "release",
        toName: "p1",
        progress: "schema sent",
        conversationId: "sid-p1|sid-release",
        isOpen: true,
        isStale: false,
      },
    ]);
  });

  it("shows feed rows newest first, with a chip only for states someone may act on and the body without its envelope", () => {
    const model = commsModel({
      threads: [thread("t1", "BLOCKED", NOW_MS - MINUTE_MS, [message(1, "p1", "release", "BLOCKED", NOW_MS - MINUTE_MS, "needs a decision")])],
      sends: [
        send("sid-release", "p1", NOW_MS - 30 * MINUTE_MS, {
          text: "[connect thread=t0 from=release to=p1 msg=1 state=WORKING]\nprogress: none\ncan you rerun the norms check?",
        }),
      ],
    });
    const feed = viewState({ model }).feed;
    expect(feed.map((row) => [row.fromName, row.toName, row.chip?.label, row.text])).toEqual([
      ["p1", "release", "BLOCKED", "needs a decision"],
      ["release", "p1", undefined, "can you rerun the norms check?"],
    ]);
    expect(feed[0].timeLabel).toBe(clockTime(NOW_MS - MINUTE_MS));
  });
});

describe("switchboardNodes", () => {
  it("shows live Codex sessions even without a conversation and defaults other sessions to Claude", () => {
    const codex = liveSession("sid-codex", "codex", { kind: "codex", model: "gpt-6-luna", status: "busy" });
    const claude = { ...RELEASE, model: "sonnet" };
    expect(switchboardNodes([], [claude, codex]).map((node) => [node.name, node.agentKind, node.aiName, node.model, node.isBusy])).toEqual([
      ["codex", "codex", "GPT", "gpt-6-luna", true],
      ["release", "claude", "Claude", "sonnet", false],
    ]);
  });

  it("gives legacy Gemini peers the Antigravity shape and tag even without a model", () => {
    const log = parseThreadLog("t1", "# t1 requester=release peer=helper peer_kind=gemini\nrelease -> helper WORKING: brief sent");
    const { conversations } = commsModel({ threads: [{ ...thread("t1", "WORKING", NOW_MS, []), ...log }] });
    expect(switchboardNodes(conversations, [])).toContainEqual(
      expect.objectContaining({ name: "helper", agentKind: "antigravity", aiName: "Antigravity", model: undefined }),
    );
  });

  it("keeps the header model on the offline peer when its reply is the latest message", () => {
    const log = parseThreadLog("t1", [
      "# t1 requester=release peer=connect-peer mode=consult peer_kind=codex peer_model=gpt-6-luna",
      "release -> connect-peer WORKING: brief sent",
      "connect-peer -> release WORKING: checking",
    ].join("\n"));
    const model = commsModel({
      liveSessions: [],
      rememberedSessionNames: new Map([["sid-peer", "Connect Peer"]]),
      threads: [{ ...thread("t1", "WORKING", NOW_MS - MINUTE_MS, []), ...log }],
      sends: [send("sid-peer", "release", NOW_MS)],
    });
    expect(switchboardNodes(model.conversations, []).map((node) => [node.name, node.agentKind, node.model])).toEqual([
      ["Connect Peer", "codex", "gpt-6-luna"],
      ["release", "claude", undefined],
    ]);
  });

  it("matches a peer by slug when only its reply was logged and neither session is known", () => {
    const pair = thread("t1", "WORKING", NOW_MS, [message(2, "Connect Peer", "release", "WORKING", NOW_MS)]);
    const { conversations } = commsModel({
      liveSessions: [],
      threads: [{ ...pair, peerName: "connect-peer", peerKind: "codex" }],
    });
    expect(switchboardNodes(conversations, []).map((node) => [node.name, node.agentKind, node.model])).toEqual([
      ["Connect Peer", "codex", undefined],
      ["release", "claude", undefined],
    ]);
  });

  it("uses the live kind and model over the header, including when the live model is unknown", () => {
    const pair = thread("t1", "WORKING", NOW_MS, [message(1, "release", "p1", "WORKING", NOW_MS)]);
    const { conversations } = commsModel({ threads: [{ ...pair, peerKind: "antigravity", peerModel: "gemini-pro" }] });
    const codex = { ...PEER, kind: "codex" };
    expect(switchboardNodes(conversations, [])[0]).toMatchObject({ agentKind: "antigravity", model: "gemini-pro" });
    expect(switchboardNodes(conversations, [{ ...codex, model: "gpt-6-luna" }])[0]).toMatchObject({ agentKind: "codex", model: "gpt-6-luna" });
    expect(switchboardNodes(conversations, [codex])[0]).toMatchObject({ agentKind: "codex", model: undefined });
    const agy = { ...PEER, kind: "antigravity", model: "gemini-4-hydrogen-high" };
    expect(switchboardNodes(conversations, [agy])[0]).toMatchObject({ agentKind: "antigravity", model: "gemini-4-hydrogen-high" });
    expect(switchboardNodes(conversations, [PEER])[0]).toMatchObject({ agentKind: "claude", model: undefined });
  });

  it("falls back to the header model when the live session of the same kind has none yet", () => {
    const pair = thread("t1", "WORKING", NOW_MS, [message(1, "release", "p1", "WORKING", NOW_MS)]);
    const { conversations } = commsModel({ threads: [{ ...pair, peerKind: "codex", peerModel: "gpt-6-luna" }] });
    expect(switchboardNodes(conversations, [{ ...PEER, kind: "codex" }])[0]).toMatchObject({ agentKind: "codex", model: "gpt-6-luna" });
  });

  it("marks busy sessions, but not one waiting for input on a background shell", () => {
    const busy = liveSession("sid-busy", "busy", { status: "busy" });
    const waiting = liveSession("sid-wait", "waiting", { status: "busy", isWaitingWithBackgroundShell: true });
    expect(switchboardNodes([], [busy, waiting]).map((node) => [node.name, node.isBusy])).toEqual([
      ["busy", true],
      ["waiting", false],
    ]);
  });

  it("with many sessions keeps only linked, talking, and busy ones, capped", () => {
    const idleSessions: LiveSession[] = Array.from({ length: 12 }, (_, index) => liveSession(`sid-idle-${index}`, `idle-${index}`));
    const busySession = liveSession("sid-busy", "busy", { status: "busy" });
    const model = commsModel({
      liveSessions: [RELEASE, PEER, busySession, ...idleSessions],
      sends: [send("sid-release", "p1", NOW_MS - MINUTE_MS)],
    });
    const nodes = switchboardNodes(model.conversations, [RELEASE, PEER, busySession, ...idleSessions]);
    expect(nodes.map((node) => node.name)).toEqual(["busy", "p1", "release"]);
    expect(nodes.length).toBeLessThanOrEqual(MAX_SWITCHBOARD_SESSIONS);
  });

  it("shows every live session when there are few", () => {
    const quiet = liveSession("sid-quiet", "quiet");
    expect(switchboardNodes([], [RELEASE, quiet]).map((node) => node.name)).toEqual(["quiet", "release"]);
  });
});

describe("switchboardNodes live rule", () => {
  const noTerminal = { hasTerminalHere: () => false, overseerTitle: () => undefined };
  const nodeKeys = (nodes: { key: string }[]) => nodes.map((node) => node.key);

  it("never shows a suspended Claude session, even in a live thread", () => {
    const model = commsModel({
      rememberedSessionNames: new Map([["sid-gone", "old work"]]),
      threads: [thread("t1", "WORKING", NOW_MS - MINUTE_MS, [message(1, "release", "old work", "WORKING", NOW_MS - MINUTE_MS)])],
      sends: [send("sid-gone", "release", NOW_MS - MINUTE_MS)],
    });
    expect(nodeKeys(switchboardNodes(model.conversations, [RELEASE], noTerminal))).toEqual(["sid-release"]);
  });

  it("shows an idle Claude session with no conversation, and an idle Codex session only with its terminal open here", () => {
    const codex = liveSession("sid-codex", undefined, { kind: "codex" });
    const hasCodexTerminal = { ...noTerminal, hasTerminalHere: (sessionId: string) => sessionId === "sid-codex" };
    expect(nodeKeys(switchboardNodes([], [RELEASE, codex], hasCodexTerminal))).toEqual(["sid-codex", "sid-release"]);
    expect(nodeKeys(switchboardNodes([], [RELEASE, codex], noTerminal))).toEqual(["sid-release"]);
  });

  it("shows an idle Codex session with no terminal only while it is in a live thread", () => {
    const codex = liveSession("sid-codex", "codex peer", { kind: "codex" });
    const liveSessions = [RELEASE, codex];
    const recentSend = send("sid-release", "codex peer", NOW_MS - MINUTE_MS);
    const openThread = thread("t1", "WORKING", NOW_MS - MINUTE_MS, [message(1, "release", "codex peer", "WORKING", NOW_MS - MINUTE_MS)]);
    const doneThread = thread("t1", "DONE", NOW_MS - MINUTE_MS, [message(1, "release", "codex peer", "DONE", NOW_MS - MINUTE_MS)]);
    const inThread = commsModel({ liveSessions, threads: [openThread], sends: [recentSend] });
    const recentlyDone = commsModel({ liveSessions, threads: [doneThread], sends: [recentSend] });
    const sendOnly = commsModel({ liveSessions, sends: [recentSend] });
    expect(nodeKeys(switchboardNodes(inThread.conversations, liveSessions, noTerminal))).toEqual(["sid-codex", "sid-release"]);
    expect(recentlyDone.conversations[0].active).toBe(true);
    expect(nodeKeys(switchboardNodes(recentlyDone.conversations, liveSessions, noTerminal))).toEqual(["sid-release"]);
    expect(nodeKeys(switchboardNodes(sendOnly.conversations, liveSessions, noTerminal))).toEqual(["sid-release"]);
  });

  it("shows a background subagent only while it is in a live thread, never from a plain send", () => {
    const subagent = liveSession("sid-bg", "helper", { kind: "background", status: "background" });
    const liveSessions = [RELEASE, subagent];
    const openThread = thread("t1", "WORKING", NOW_MS - MINUTE_MS, [message(1, "release", "helper", "WORKING", NOW_MS - MINUTE_MS)]);
    const inThread = commsModel({ liveSessions, threads: [openThread] });
    const sendOnly = commsModel({ liveSessions, sends: [send("sid-release", "helper", NOW_MS - MINUTE_MS)] });
    expect(nodeKeys(switchboardNodes([], liveSessions, noTerminal))).toEqual(["sid-release"]);
    expect(nodeKeys(switchboardNodes(inThread.conversations, liveSessions, noTerminal))).toEqual(["sid-bg", "sid-release"]);
    expect(nodeKeys(switchboardNodes(sendOnly.conversations, liveSessions, noTerminal))).toEqual(["sid-release"]);
  });

  it("shows an unresolved name only while its thread is live, and drops its edge otherwise", () => {
    const openThread = thread("t1", "WORKING", NOW_MS - MINUTE_MS, [message(1, "release", "helper", "WORKING", NOW_MS - MINUTE_MS)]);
    const doneThread = thread("t1", "DONE", NOW_MS - 30 * MINUTE_MS, [message(1, "release", "helper", "DONE", NOW_MS - 30 * MINUTE_MS)]);
    const live = viewState({ model: commsModel({ threads: [openThread] }) });
    const closed = viewState({ model: commsModel({ threads: [doneThread] }) });
    expect(nodeKeys(live.nodes)).toContain("name:helper");
    expect(live.edges).toHaveLength(1);
    expect(nodeKeys(closed.nodes)).toEqual(["sid-p1", "sid-release"]);
    expect(closed.edges).toEqual([]);
    expect(closed.threads).toHaveLength(1);
  });
});

describe("switchboardNodes labels", () => {
  const titled = (titles: Record<string, string>) => ({ hasTerminalHere: () => true, overseerTitle: (sessionId: string) => titles[sessionId] });
  const nodeNames = (nodes: { key: string; name: string }[]) => Object.fromEntries(nodes.map((node) => [node.key, node.name]));

  it("labels by the Overseer title, then the agent's own name, then the peer_name header, then the AI and a short id", () => {
    const codexWithPeerName = liveSession("sid-codex-named", undefined, { kind: "codex" });
    const bareCodex = liveSession("0123456789abcdef", undefined, { kind: "codex" });
    const bareClaude = liveSession("fedcba9876543210", undefined);
    const liveSessions = [RELEASE, PEER, codexWithPeerName, bareCodex, bareClaude];
    const log = parseThreadLog("t1", "# t1 requester=release peer=sid-codex-named peer_name=Spike Runner peer_kind=codex\nrelease -> sid-codex-named WORKING: go");
    const model = commsModel({ liveSessions, threads: [{ ...thread("t1", "WORKING", NOW_MS, []), ...log }] });
    const names = nodeNames(switchboardNodes(model.conversations, liveSessions, titled({ "sid-p1": "Fix the login bug" })));
    expect(names).toEqual({
      "sid-p1": "Fix the login bug",
      "sid-release": "release",
      "sid-codex-named": "Spike Runner",
      "0123456789abcdef": "GPT 01234567",
      fedcba9876543210: "Claude fedcba98",
    });
  });

  it("never shows a subagent's agent id as its name, and makes no node for it from a plain send", () => {
    const subagentId = "a4c8f1344033863aa";
    const openThread = thread("t1", "WORKING", NOW_MS - MINUTE_MS, [message(1, "release", subagentId, "WORKING", NOW_MS - MINUTE_MS)]);
    const inThread = commsModel({ threads: [openThread] });
    const sendOnly = commsModel({ sends: [send("sid-release", subagentId, NOW_MS - MINUTE_MS)] });
    expect(nodeNames(switchboardNodes(inThread.conversations, [RELEASE], titled({})))[`name:${subagentId}`]).toBe("Claude a4c8f134");
    expect(nodeNames(switchboardNodes(sendOnly.conversations, [RELEASE], titled({})))).not.toHaveProperty(`name:${subagentId}`);
  });

  it("names thread and feed rows the way their nodes are named", () => {
    const subagentId = "a4c8f1344033863aa";
    const openThread = thread("t1", "WORKING", NOW_MS - MINUTE_MS, [message(1, "p1", subagentId, "WORKING", NOW_MS - MINUTE_MS)]);
    const state = viewState({ model: commsModel({ threads: [openThread] }), overseerTitle: (sessionId) => (sessionId === "sid-p1" ? "Fix the login bug" : undefined) });
    expect(state.threads.map((row) => [row.fromName, row.toName])).toEqual([["Fix the login bug", "Claude a4c8f134"]]);
    expect(state.feed.map((row) => [row.fromName, row.toName])).toEqual([["Fix the login bug", "Claude a4c8f134"]]);
  });
});

describe("splitMessage", () => {
  it("strips the envelope and reads the progress line", () => {
    expect(splitMessage("[connect thread=t from=a to=b msg=2 state=WORKING]\nprogress: v2 confirmed\nv2 only.")).toEqual({
      progress: "v2 confirmed",
      body: "v2 only.",
    });
  });

  it("leaves a plain message whole", () => {
    expect(splitMessage("just text\nline two")).toEqual({ progress: undefined, body: "just text\nline two" });
  });
});

describe("threadRequester", () => {
  it("matches the first sender to its conversation side by name slug", () => {
    const named = liveSession("sid-comms", "Agent Comms");
    const model = commsModel({
      liveSessions: [named, PEER],
      threads: [thread("t1", "WORKING", NOW_MS, [message(1, "agent-comms", "p1", "WORKING", NOW_MS)])],
    });
    expect(threadRequester(model.threads[0], model.conversations)?.sessionId).toBe("sid-comms");
  });
});

describe("stopCheck", () => {
  it("allows a stop only for an idle session with a terminal here", () => {
    expect(stopCheck(RELEASE, true, "release", "t1")).toEqual({ canStop: true });
    expect(stopCheck(liveSession("s", "w", { status: "busy", isWaitingWithBackgroundShell: true }), true, "w", "t1")).toEqual({ canStop: true });
  });

  it("says why it can't stop, naming the thread in the command to run", () => {
    const refusal = (check: ReturnType<typeof stopCheck>) => (check.canStop ? "" : check.reason);
    expect(refusal(stopCheck(undefined, true, "release", "t1"))).toMatch(/isn't running/);
    expect(refusal(stopCheck(RELEASE, false, "release", "20261217-auth"))).toContain("Run /djt-connect stop 20261217-auth in its own terminal");
    expect(refusal(stopCheck(liveSession("s", "release", { status: "busy" }), true, "release", "t1"))).toMatch(/is busy/);
    expect(refusal(stopCheck(RELEASE, true, "release", "t1", true))).toMatch(/isn't a Claude session/);
  });

  it("refuses a thread id that can't be typed safely", () => {
    const check = stopCheck(RELEASE, true, "release", "t1\n/clear");
    expect(check.canStop).toBe(false);
    expect(stopCheck(RELEASE, true, "release", "t1 extra").canStop).toBe(false);
  });
});

describe("stopSlashCommand", () => {
  it("names the thread to stop", () => {
    expect(stopSlashCommand("20261217-auth")).toBe("/djt-connect stop 20261217-auth");
  });
});

describe("stale and unreadable", () => {
  it("marks a stale thread row and draws no edge for it", () => {
    const quietMs = NOW_MS - STALE_THREAD_MS - MINUTE_MS;
    const model = commsModel({ threads: [thread("t-old", "WORKING", quietMs, [message(1, "release", "p1", "WORKING", quietMs)])] });
    const state = viewState({ model });
    expect(state.threads.map((row) => [row.id, row.isOpen, row.isStale, row.stateLabel])).toEqual([["t-old", true, true, "WORKING"]]);
    expect(state.edges).toEqual([]);
    expect(state.activeConversationCount).toBe(0);
  });

  it("notes sends too large to show", () => {
    expect(viewState({ model: commsModel({}) }).unreadableSendNote).toBeUndefined();
    expect(viewState({ model: commsModel({ unreadableSendTimesMs: [NOW_MS] }) }).unreadableSendNote).toBe("1 message too large to show");
    expect(viewState({ model: commsModel({ unreadableSendTimesMs: [NOW_MS, NOW_MS] }) }).unreadableSendNote).toBe("2 messages too large to show");
  });
});
