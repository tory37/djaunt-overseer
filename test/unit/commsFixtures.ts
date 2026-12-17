import { CommsSendEvent } from "../../src/commsEvents";
import { buildCommsModel, CommsModelInput } from "../../src/commsModel";
import { InboxThread, ThreadMessage, ThreadState } from "../../src/inboxThreads";
import { LiveSession } from "../../src/liveParse";

export const NOW_MS = 1_800_000_000_000;
export const MINUTE_MS = 60_000;

export function liveSession(sessionId: string, name: string | undefined, changes: Partial<LiveSession> = {}): LiveSession {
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
    ...changes,
  };
}

export const RELEASE = liveSession("sid-release", "release");
export const PEER = liveSession("sid-p1", "p1");

export function send(fromSessionId: string, to: string, atMs: number, changes: Partial<CommsSendEvent> = {}): CommsSendEvent {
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

export function message(n: number, from: string, to: string, state: ThreadState, atMs: number, progress = `step ${n}`): ThreadMessage {
  return { atLabel: "", atMs, n, from, to, state, progress };
}

export function thread(id: string, state: ThreadState, lastActivityMs: number, messages: ThreadMessage[]): InboxThread {
  return { id, dir: `/inbox/${id}`, state, messages, lastActivityMs };
}

export function commsModel(changes: Partial<CommsModelInput>) {
  return buildCommsModel({ threads: [], sends: [], liveSessions: [RELEASE, PEER], nowMs: NOW_MS, ...changes });
}
