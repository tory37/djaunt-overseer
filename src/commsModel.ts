import { CommsSendEvent } from "./commsEvents";
import { AgentKind, InboxThread, isOpenThreadState, ThreadState } from "./inboxThreads";
import { LiveSession } from "./liveParse";

export const ACTIVE_WINDOW_MS = 10 * 60_000;
// The same timeout as /djt-connect's own stop rule for a quiet peer.
export const SILENCE_ALERT_MS = 30 * 60_000;
export const CLOSED_THREAD_RETENTION_MS = 24 * 60 * 60_000;
// An open thread quiet this long was likely abandoned: it stops counting as active and raises no more alerts.
export const STALE_THREAD_MS = 24 * 60 * 60_000;
export const STALE_THREAD_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const SEND_RETENTION_MS = 24 * 60 * 60_000;
// A /djt-connect message is both a SendMessage call and a log line; the log keeps only the second, so they pair within this window.
export const SAME_MESSAGE_WINDOW_MS = 2 * 60_000;
export const MAX_FEED_ITEMS = 200;
const SHORT_SESSION_ID_LENGTH = 8;
const UNRESOLVED_NAME_KEY_PREFIX = "name:";
const CONVERSATION_ID_SEPARATOR = "|";

export type ConversationState = ThreadState | "MESSAGE";
export type CommsAlertKind = "BLOCKED" | "DONE" | "SILENT" | "MODE_MISMATCH";
export type FeedItemSource = "send" | "thread" | "both";

export interface CommsParticipant {
  key: string;
  sessionId: string | undefined;
  name: string;
  displayName?: string;
  agentKind?: AgentKind;
  model?: string;
}

type ThreadPeerDetails = Pick<CommsParticipant, "displayName" | "agentKind" | "model">;

export interface CommsFeedItem {
  key: string;
  atMs: number;
  conversationId: string;
  from: CommsParticipant;
  to: CommsParticipant;
  state: ConversationState;
  summary: string | undefined;
  text: string;
  progress: string | undefined;
  messageText: string | undefined;
  messageNumber: number | undefined;
  threadId: string | undefined;
  source: FeedItemSource;
}

export interface CommsConversation {
  id: string;
  participants: [CommsParticipant, CommsParticipant];
  messageCount: number;
  lastAtMs: number;
  lastText: string;
  state: ConversationState;
  threadId: string | undefined;
  active: boolean;
  hasLiveThread: boolean;
  modeMismatch: boolean;
}

export interface CommsThread extends InboxThread {
  isOpen: boolean;
  isStale: boolean;
  conversationId: string | undefined;
}

export interface CommsAlert {
  key: string;
  kind: CommsAlertKind;
  text: string;
  conversationId: string | undefined;
  threadId: string | undefined;
}

export interface CommsModel {
  conversations: CommsConversation[];
  threads: CommsThread[];
  feed: CommsFeedItem[];
  alerts: CommsAlert[];
  linksBySessionId: Map<string, string[]>;
  unreadableSendCount: number;
}

export interface CommsModelInput {
  threads: InboxThread[];
  sends: CommsSendEvent[];
  liveSessions: Iterable<LiveSession>;
  nowMs: number;
  rememberedSessionNames?: ReadonlyMap<string, string>;
  unreadableSendTimesMs?: readonly number[];
}

interface SendEntry {
  send: CommsSendEvent;
  from: CommsParticipant;
  to: CommsParticipant;
}

export const EMPTY_COMMS_MODEL: CommsModel = {
  conversations: [],
  threads: [],
  feed: [],
  alerts: [],
  linksBySessionId: new Map(),
  unreadableSendCount: 0,
};

export function buildCommsModel(input: CommsModelInput): CommsModel {
  const resolver = new ParticipantResolver(input.liveSessions, input.rememberedSessionNames ?? new Map());
  const threads = visibleThreads(input.threads, input.nowMs, resolver);
  resolver.addThreadPeers(threads);
  const sendEntries = input.sends
    .filter((send) => input.nowMs - send.atMs <= SEND_RETENTION_MS)
    .map((send) => ({ send, from: resolver.forSession(send.fromSessionId), to: resolver.forName(send.to) }));
  const allFeedItems = mergedFeedItems(threads, sendEntries, resolver);
  const conversations = buildConversations(allFeedItems, threads, sendEntries, input.nowMs);
  return {
    conversations,
    threads,
    feed: allFeedItems.slice(0, MAX_FEED_ITEMS),
    alerts: [...threadAlerts(threads, input.nowMs), ...modeMismatchAlerts(conversations)],
    linksBySessionId: linksBySessionId(conversations),
    unreadableSendCount: (input.unreadableSendTimesMs ?? []).filter((atMs) => input.nowMs - atMs <= SEND_RETENTION_MS).length,
  };
}

export function sessionNameSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

interface NamedSession {
  sessionId: string;
  name: string | undefined;
}

// A session that has ended keeps the name it last had live, so its sends and its log lines still land on one key.
class ParticipantResolver {
  private readonly byId = new Map<string, NamedSession>();
  private readonly byExactName = new Map<string, NamedSession>();
  private readonly bySlug = new Map<string, NamedSession>();
  private readonly peersByKey = new Map<string, ThreadPeerDetails>();

  constructor(liveSessions: Iterable<LiveSession>, rememberedSessionNames: ReadonlyMap<string, string>) {
    for (const [sessionId, name] of rememberedSessionNames) {
      this.add({ sessionId, name });
    }
    for (const liveSession of liveSessions) {
      this.add(liveSession);
    }
  }

  private add(session: NamedSession): void {
    this.byId.set(session.sessionId, session);
    if (session.name !== undefined && session.name !== "") {
      this.byExactName.set(session.name, session);
      this.bySlug.set(sessionNameSlug(session.name), session);
    }
  }

  addThreadPeers(threads: CommsThread[]): void {
    for (const thread of threads) {
      const peerName = thread.peerName ?? thread.messages[0]?.to;
      if (peerName === undefined || (thread.peerKind === undefined && thread.peerDisplayName === undefined)) {
        continue;
      }
      const { key } = this.forName(peerName);
      if (!this.peersByKey.has(key)) {
        this.peersByKey.set(key, threadPeerDetails(thread));
      }
    }
  }

  forSession(sessionId: string): CommsParticipant {
    const name = this.byId.get(sessionId)?.name || sessionId.slice(0, SHORT_SESSION_ID_LENGTH);
    return { key: sessionId, sessionId, name, ...this.peersByKey.get(sessionId) };
  }

  forName(name: string): CommsParticipant {
    const knownSession = this.byId.get(name) ?? this.byExactName.get(name) ?? this.bySlug.get(sessionNameSlug(name));
    if (knownSession !== undefined) {
      const { sessionId } = knownSession;
      return { key: sessionId, sessionId, name: knownSession.name || name, ...this.peersByKey.get(sessionId) };
    }
    const nameSlug = sessionNameSlug(name);
    const key = `${UNRESOLVED_NAME_KEY_PREFIX}${nameSlug === "" ? name : nameSlug}`;
    return { key, sessionId: undefined, name, ...this.peersByKey.get(key) };
  }
}

// Only set fields are kept, so spreading the details onto a participant never blanks one it already has.
function threadPeerDetails(thread: CommsThread): ThreadPeerDetails {
  const details: ThreadPeerDetails = {};
  if (thread.peerDisplayName !== undefined) {
    details.displayName = thread.peerDisplayName;
  }
  if (thread.peerKind !== undefined) {
    details.agentKind = thread.peerKind;
    details.model = thread.peerModel;
  }
  return details;
}

function conversationIdOf(first: CommsParticipant, second: CommsParticipant): string {
  return [first.key, second.key].sort().join(CONVERSATION_ID_SEPARATOR);
}

function visibleThreads(threads: InboxThread[], nowMs: number, resolver: ParticipantResolver): CommsThread[] {
  const shownThreads = threads
    .map((thread) => {
      const firstMessage = thread.messages[0];
      const conversationId =
        firstMessage === undefined
          ? undefined
          : conversationIdOf(resolver.forName(firstMessage.from), resolver.forName(firstMessage.to));
      const isOpen = isOpenThreadState(thread.state);
      const isStale = isOpen && nowMs - thread.lastActivityMs >= STALE_THREAD_MS;
      return { ...thread, isOpen, isStale, conversationId };
    })
    .filter((thread) => nowMs - thread.lastActivityMs <= threadRetentionMs(thread));
  return shownThreads.sort(
    (first, second) => threadSortRank(first) - threadSortRank(second) || second.lastActivityMs - first.lastActivityMs,
  );
}

function threadRetentionMs(thread: CommsThread): number {
  return thread.isOpen ? STALE_THREAD_RETENTION_MS : CLOSED_THREAD_RETENTION_MS;
}

function threadSortRank(thread: CommsThread): number {
  if (thread.isStale) {
    return 2;
  }
  return thread.isOpen ? 0 : 1;
}

// Newest first. Each log line takes the closest unclaimed send in the same direction, so one message shows once.
function mergedFeedItems(threads: CommsThread[], sendEntries: SendEntry[], resolver: ParticipantResolver): CommsFeedItem[] {
  const claimedSends = new Set<SendEntry>();
  const feedItems: CommsFeedItem[] = [];
  for (const thread of threads) {
    for (const message of thread.messages) {
      const from = resolver.forName(message.from);
      const to = resolver.forName(message.to);
      const atMs = message.atMs ?? thread.lastActivityMs;
      const matchingSend = closestUnclaimedSend(sendEntries, claimedSends, from.key, to.key, atMs);
      if (matchingSend !== undefined) {
        claimedSends.add(matchingSend);
      }
      feedItems.push({
        key: `thread:${thread.id}:${message.n}`,
        atMs: matchingSend?.send.atMs ?? atMs,
        conversationId: conversationIdOf(from, to),
        from: matchingSend?.from ?? from,
        to: matchingSend?.to ?? to,
        state: message.state,
        summary: matchingSend?.send.summary,
        text: message.progress || matchingSend?.send.text || "",
        progress: message.progress || undefined,
        messageText: matchingSend?.send.text,
        messageNumber: message.n,
        threadId: thread.id,
        source: matchingSend === undefined ? "thread" : "both",
      });
    }
  }
  for (const sendEntry of sendEntries) {
    if (claimedSends.has(sendEntry)) {
      continue;
    }
    const { send, from, to } = sendEntry;
    feedItems.push({
      key: `send:${send.msgId ?? `${send.fromSessionId}:${send.atMs}:${send.to}`}`,
      atMs: send.atMs,
      conversationId: conversationIdOf(from, to),
      from,
      to,
      state: "MESSAGE",
      summary: send.summary,
      text: send.text,
      progress: undefined,
      messageText: send.text,
      messageNumber: undefined,
      threadId: undefined,
      source: "send",
    });
  }
  return feedItems.sort((first, second) => second.atMs - first.atMs);
}

function closestUnclaimedSend(
  sendEntries: SendEntry[],
  claimedSends: Set<SendEntry>,
  fromKey: string,
  toKey: string,
  atMs: number,
): SendEntry | undefined {
  let closestSend: SendEntry | undefined;
  let closestGapMs = SAME_MESSAGE_WINDOW_MS;
  for (const sendEntry of sendEntries) {
    const gapMs = Math.abs(sendEntry.send.atMs - atMs);
    const isSameDirection = sendEntry.from.key === fromKey && sendEntry.to.key === toKey;
    if (isSameDirection && !claimedSends.has(sendEntry) && gapMs <= closestGapMs) {
      closestSend = sendEntry;
      closestGapMs = gapMs;
    }
  }
  return closestSend;
}

function buildConversations(
  feedItems: CommsFeedItem[],
  threads: CommsThread[],
  sendEntries: SendEntry[],
  nowMs: number,
): CommsConversation[] {
  const itemsByConversation = new Map<string, CommsFeedItem[]>();
  for (const feedItem of feedItems) {
    const conversationItems = itemsByConversation.get(feedItem.conversationId) ?? [];
    conversationItems.push(feedItem);
    itemsByConversation.set(feedItem.conversationId, conversationItems);
  }
  const conversations: CommsConversation[] = [];
  for (const [conversationId, conversationItems] of itemsByConversation) {
    const newestItem = conversationItems[0];
    const latestThread = threads
      .filter((thread) => thread.conversationId === conversationId)
      .sort((first, second) => second.lastActivityMs - first.lastActivityMs)[0];
    const lastAtMs = Math.max(newestItem.atMs, latestThread?.lastActivityMs ?? 0);
    const isThreadLive = latestThread !== undefined && latestThread.isOpen && !latestThread.isStale;
    conversations.push({
      id: conversationId,
      participants: [newestItem.from, newestItem.to],
      messageCount: conversationItems.length,
      lastAtMs,
      lastText: newestItem.text,
      state: latestThread?.state ?? "MESSAGE",
      threadId: latestThread?.id,
      active: isThreadLive || nowMs - lastAtMs <= ACTIVE_WINDOW_MS,
      hasLiveThread: isThreadLive,
      modeMismatch: hasModeMismatch(conversationId, sendEntries),
    });
  }
  return conversations.sort(
    (first, second) => Number(second.active) - Number(first.active) || second.lastAtMs - first.lastAtMs,
  );
}

// Each side's latest reported permission mode; a session in another mode holds cross-session messages.
function permissionModesBySender(conversationId: string, sendEntries: SendEntry[]): Map<string, string> {
  const latestModeBySender = new Map<string, { atMs: number; mode: string }>();
  for (const { send, from, to } of sendEntries) {
    const latestMode = latestModeBySender.get(from.key);
    const isNewer = latestMode === undefined || send.atMs >= latestMode.atMs;
    if (conversationIdOf(from, to) === conversationId && send.fromPermissionMode !== undefined && isNewer) {
      latestModeBySender.set(from.key, { atMs: send.atMs, mode: send.fromPermissionMode });
    }
  }
  return new Map([...latestModeBySender].map(([senderKey, { mode }]) => [senderKey, mode]));
}

function hasModeMismatch(conversationId: string, sendEntries: SendEntry[]): boolean {
  const modes = new Set(permissionModesBySender(conversationId, sendEntries).values());
  return modes.size > 1;
}

function threadAlerts(threads: CommsThread[], nowMs: number): CommsAlert[] {
  const alerts: CommsAlert[] = [];
  for (const thread of threads.filter((shownThread) => !shownThread.isStale)) {
    const lastMessageNumber = thread.messages.at(-1)?.n ?? 0;
    const quietMs = nowMs - thread.lastActivityMs;
    const threadFields = { conversationId: thread.conversationId, threadId: thread.id };
    if (thread.state === "BLOCKED") {
      alerts.push({ key: `blocked:${thread.id}:${lastMessageNumber}`, kind: "BLOCKED", text: `${thread.id} is blocked`, ...threadFields });
    } else if (thread.state === "DONE" && quietMs <= ACTIVE_WINDOW_MS) {
      alerts.push({ key: `done:${thread.id}`, kind: "DONE", text: `${thread.id} is done`, ...threadFields });
    } else if ((thread.state === "WORKING" || thread.state === "INPUT_REQUIRED") && quietMs >= SILENCE_ALERT_MS) {
      alerts.push({
        key: `silent:${thread.id}:${Math.round(thread.lastActivityMs)}`,
        kind: "SILENT",
        text: `${thread.id} has been quiet for ${Math.floor(quietMs / 60_000)} minutes`,
        ...threadFields,
      });
    }
  }
  return alerts;
}

function modeMismatchAlerts(conversations: CommsConversation[]): CommsAlert[] {
  return conversations
    .filter((conversation) => conversation.active && conversation.modeMismatch)
    .map((conversation) => {
      const [first, second] = conversation.participants;
      return {
        key: `mode:${conversation.id}`,
        kind: "MODE_MISMATCH" as const,
        text: `${first.name} and ${second.name} run in different permission modes, so messages may be held`,
        conversationId: conversation.id,
        threadId: conversation.threadId,
      };
    });
}

function linksBySessionId(conversations: CommsConversation[]): Map<string, string[]> {
  const peerNamesBySession = new Map<string, Set<string>>();
  for (const conversation of conversations.filter((activeConversation) => activeConversation.active)) {
    const [first, second] = conversation.participants;
    for (const [self, peer] of [
      [first, second],
      [second, first],
    ]) {
      if (self.sessionId === undefined || self.key === peer.key) {
        continue;
      }
      const peerNames = peerNamesBySession.get(self.sessionId) ?? new Set<string>();
      peerNames.add(peer.name);
      peerNamesBySession.set(self.sessionId, peerNames);
    }
  }
  return new Map([...peerNamesBySession].map(([sessionId, peerNames]) => [sessionId, [...peerNames].sort()]));
}
