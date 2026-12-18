import { describe, expect, it } from "vitest";
import { CommsSendEvent } from "../../src/commsEvents";
import {
  ACTIVE_WINDOW_MS,
  buildCommsModel,
  CLOSED_THREAD_RETENTION_MS,
  CommsModelInput,
  SAME_MESSAGE_WINDOW_MS,
  SILENCE_ALERT_MS,
  STALE_THREAD_MS,
  STALE_THREAD_RETENTION_MS,
} from "../../src/commsModel";
import { InboxThread, ThreadMessage, ThreadState } from "../../src/inboxThreads";
import { LiveSession } from "../../src/liveParse";

const NOW_MS = 1_800_000_000_000;
const MINUTE_MS = 60_000;

function liveSession(sessionId: string, name: string | undefined): LiveSession {
  return {
    sessionId,
    agentId: undefined,
    pid: undefined,
    kind: "interactive",
    status: "idle",
    isWaitingWithBackgroundShell: false,
    hasBackgroundShell: false,
    name,
    cwd: undefined,
    processCount: 1,
  };
}

const AGENT_COMMS = liveSession("sid-comms", "Agent Comms");
const CONNECT_PEER = liveSession("sid-peer", "Connect Peer");

function send(fromSessionId: string, to: string, atMs: number, changes: Partial<CommsSendEvent> = {}): CommsSendEvent {
  return {
    atMs,
    fromSessionId,
    fromPermissionMode: "auto",
    to,
    summary: undefined,
    text: `${fromSessionId} to ${to}`,
    wantsIdleNotice: false,
    msgId: `${fromSessionId}-${atMs}`,
    delivered: true,
    ...changes,
  };
}

function message(n: number, from: string, to: string, state: ThreadState, atMs: number): ThreadMessage {
  return { atLabel: "", atMs, n, from, to, state, progress: `step ${n}` };
}

function thread(id: string, state: ThreadState, lastActivityMs: number, messages: ThreadMessage[]): InboxThread {
  return { id, dir: `/inbox/${id}`, state, messages, lastActivityMs };
}

function model(changes: Partial<CommsModelInput>) {
  return buildCommsModel({ threads: [], sends: [], liveSessions: [AGENT_COMMS, CONNECT_PEER], nowMs: NOW_MS, ...changes });
}

describe("conversations", () => {
  it("joins sends into one conversation per pair, by session id for the sender and by exact name or slug for the target", () => {
    const { conversations, linksBySessionId } = model({
      sends: [send("sid-comms", "Connect Peer", NOW_MS - 2 * MINUTE_MS), send("sid-peer", "agent-comms", NOW_MS - MINUTE_MS)],
    });
    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({
      id: "sid-comms|sid-peer",
      messageCount: 2,
      lastAtMs: NOW_MS - MINUTE_MS,
      lastText: "sid-peer to agent-comms",
      state: "MESSAGE",
      active: true,
      hasLiveThread: false,
      modeMismatch: false,
    });
    expect(linksBySessionId.get("sid-comms")).toEqual(["Connect Peer"]);
    expect(linksBySessionId.get("sid-peer")).toEqual(["Agent Comms"]);
  });

  it("keeps an unknown target by name and goes inactive after the active window", () => {
    const { conversations, linksBySessionId } = model({ sends: [send("sid-comms", "Gone Away", NOW_MS - ACTIVE_WINDOW_MS - 1)] });
    expect(conversations[0].participants.map((participant) => participant.key)).toEqual(["sid-comms", "name:gone-away"]);
    expect(conversations[0].active).toBe(false);
    expect(linksBySessionId.size).toBe(0);
  });

  it("takes state from the matching thread, which keeps the pair active while open", () => {
    const oldMs = NOW_MS - 3 * ACTIVE_WINDOW_MS;
    const { conversations } = model({
      threads: [thread("t-open", "INPUT_REQUIRED", oldMs, [message(1, "Agent Comms", "connect-peer", "INPUT_REQUIRED", oldMs)])],
    });
    expect(conversations[0]).toMatchObject({ id: "sid-comms|sid-peer", state: "INPUT_REQUIRED", threadId: "t-open", active: true });
  });

  it("flags a pair whose sides report different permission modes", () => {
    const { conversations, alerts } = model({
      sends: [
        send("sid-comms", "Connect Peer", NOW_MS - 3 * MINUTE_MS, { fromPermissionMode: "default" }),
        send("sid-comms", "Connect Peer", NOW_MS - 2 * MINUTE_MS, { fromPermissionMode: "auto" }),
        send("sid-peer", "Agent Comms", NOW_MS - MINUTE_MS, { fromPermissionMode: "plan" }),
      ],
    });
    expect(conversations[0].modeMismatch).toBe(true);
    expect(alerts.map((alert) => alert.key)).toEqual(["mode:sid-comms|sid-peer"]);
    const sameMode = model({ sends: [send("sid-comms", "Connect Peer", NOW_MS), send("sid-peer", "Agent Comms", NOW_MS)] });
    expect(sameMode.conversations[0].modeMismatch).toBe(false);
  });
});

describe("remembered session names", () => {
  it("resolves a sender that is no longer live to its remembered name, so its sends pair with its log lines", () => {
    const loggedMs = NOW_MS - 5 * MINUTE_MS;
    const { feed, conversations } = buildCommsModel({
      threads: [thread("t1", "WORKING", loggedMs, [message(1, "Agent Comms", "connect-peer", "WORKING", loggedMs)])],
      sends: [send("sid-comms", "Connect Peer", loggedMs + 30_000)],
      liveSessions: [CONNECT_PEER],
      rememberedSessionNames: new Map([["sid-comms", "Agent Comms"]]),
      nowMs: NOW_MS,
    });
    expect(feed.map((item) => [item.source, item.from.key, item.from.name])).toEqual([["both", "sid-comms", "Agent Comms"]]);
    expect(conversations.map((conversation) => conversation.id)).toEqual(["sid-comms|sid-peer"]);
  });

  it("splits a dead sender's sends from its log lines without a remembered name", () => {
    const loggedMs = NOW_MS - 5 * MINUTE_MS;
    const { conversations } = buildCommsModel({
      threads: [thread("t1", "WORKING", loggedMs, [message(1, "Agent Comms", "connect-peer", "WORKING", loggedMs)])],
      sends: [send("sid-comms", "Connect Peer", loggedMs + 30_000)],
      liveSessions: [CONNECT_PEER],
      nowMs: NOW_MS,
    });
    expect(conversations).toHaveLength(2);
  });

  it("prefers a live session over a remembered one with the same name", () => {
    const { conversations } = buildCommsModel({
      threads: [],
      sends: [send("sid-peer", "Agent Comms", NOW_MS)],
      liveSessions: [AGENT_COMMS, CONNECT_PEER],
      rememberedSessionNames: new Map([["sid-old", "Agent Comms"]]),
      nowMs: NOW_MS,
    });
    expect(conversations[0].id).toBe("sid-comms|sid-peer");
  });
});

describe("feed", () => {
  it("merges a log line with its send, newest first, and keeps unmatched ones apart", () => {
    const loggedMs = NOW_MS - 5 * MINUTE_MS;
    const { feed, conversations } = model({
      threads: [thread("t1", "WORKING", loggedMs, [message(1, "Agent Comms", "connect-peer", "WORKING", loggedMs)])],
      sends: [
        send("sid-comms", "Connect Peer", loggedMs + 30_000, { summary: "brief" }),
        send("sid-comms", "Connect Peer", loggedMs + SAME_MESSAGE_WINDOW_MS + 60_000),
      ],
    });
    expect(feed.map((item) => [item.key, item.source, item.state])).toEqual([
      [`send:sid-comms-${loggedMs + SAME_MESSAGE_WINDOW_MS + 60_000}`, "send", "MESSAGE"],
      ["thread:t1:1", "both", "WORKING"],
    ]);
    expect(feed[1]).toMatchObject({ atMs: loggedMs + 30_000, summary: "brief", text: "step 1", threadId: "t1" });
    expect(conversations[0].messageCount).toBe(2);
  });

  it("does not pair a send going the other way", () => {
    const { feed } = model({
      threads: [thread("t1", "WORKING", NOW_MS, [message(1, "Agent Comms", "Connect Peer", "WORKING", NOW_MS)])],
      sends: [send("sid-peer", "Agent Comms", NOW_MS)],
    });
    expect(feed.map((item) => item.source).sort()).toEqual(["send", "thread"]);
  });
});

describe("threads and alerts", () => {
  it("lists live open threads first, then closed, then stale, and ages out closed and long-stale ones", () => {
    const { threads } = model({
      threads: [
        thread("closed-recent", "DONE", NOW_MS - MINUTE_MS, []),
        thread("closed-old", "DECLINED", NOW_MS - CLOSED_THREAD_RETENTION_MS - 1, []),
        thread("open-stale", "WORKING", NOW_MS - STALE_THREAD_MS - 1, []),
        thread("open-gone", "BLOCKED", NOW_MS - STALE_THREAD_RETENTION_MS - 1, []),
        thread("open-live", "WORKING", NOW_MS - 2 * MINUTE_MS, []),
      ],
    });
    expect(threads.map((shownThread) => [shownThread.id, shownThread.isOpen, shownThread.isStale])).toEqual([
      ["open-live", true, false],
      ["closed-recent", false, false],
      ["open-stale", true, true],
    ]);
  });

  it("keeps a stale open thread's pair inactive and raises no alerts for it", () => {
    const staleMs = NOW_MS - STALE_THREAD_MS - MINUTE_MS;
    const { conversations, alerts, linksBySessionId } = model({
      threads: [
        thread("t-stale", "BLOCKED", staleMs, [message(1, "Agent Comms", "connect-peer", "BLOCKED", staleMs)]),
        thread("t-stale-quiet", "WORKING", staleMs, []),
      ],
    });
    expect(conversations[0]).toMatchObject({ threadId: "t-stale", state: "BLOCKED", active: false });
    expect(alerts).toEqual([]);
    expect(linksBySessionId.size).toBe(0);
  });

  it("raises BLOCKED, recent DONE, and SILENT with stable keys", () => {
    const quietSinceMs = NOW_MS - SILENCE_ALERT_MS;
    const threads = [
      thread("t-blocked", "BLOCKED", NOW_MS, [message(4, "a", "b", "BLOCKED", NOW_MS)]),
      thread("t-done", "DONE", NOW_MS - MINUTE_MS, []),
      thread("t-done-earlier", "DONE", NOW_MS - ACTIVE_WINDOW_MS - 1, []),
      thread("t-quiet", "WORKING", quietSinceMs, []),
      thread("t-busy", "WORKING", quietSinceMs + 1, []),
    ];
    const first = model({ threads });
    expect(first.alerts.map((alert) => [alert.kind, alert.key])).toEqual([
      ["BLOCKED", "blocked:t-blocked:4"],
      ["SILENT", `silent:t-quiet:${quietSinceMs}`],
      ["DONE", "done:t-done"],
    ]);
    const later = buildCommsModel({ threads, sends: [], liveSessions: [], nowMs: NOW_MS + MINUTE_MS });
    expect(later.alerts.map((alert) => alert.key)).toEqual([
      "blocked:t-blocked:4",
      `silent:t-busy:${quietSinceMs + 1}`,
      `silent:t-quiet:${quietSinceMs}`,
      "done:t-done",
    ]);
  });

  it("counts unreadable sends within retention", () => {
    expect(model({ unreadableSendTimesMs: [NOW_MS - MINUTE_MS, NOW_MS - CLOSED_THREAD_RETENTION_MS - 1] }).unreadableSendCount).toBe(1);
    expect(model({}).unreadableSendCount).toBe(0);
  });

  it("drops sends older than a day", () => {
    expect(model({ sends: [send("sid-comms", "Connect Peer", NOW_MS - CLOSED_THREAD_RETENTION_MS - 1)] }).feed).toEqual([]);
  });
});
