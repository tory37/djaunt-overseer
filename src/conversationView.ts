import { CommsFeedItem, CommsModel, CommsThread } from "./commsModel";
import { clockTime, splitMessage, StateTone, stateTone } from "./connectView";

const BRIEF_FIELD_PATTERN = /^(Why you|Mode|Goal|State|Decisions so far|The ask|Writer|Done when|Artifacts|Thread dir|Receiver rules):\s*(.*)$/i;
const SHORT_CLOCK_LENGTH = 5;

export type MessageSide = "left" | "right";

export interface ConversationBrief {
  goal: string;
  writer: string | undefined;
  doneWhen: string;
  mode: string | undefined;
  summary: string;
}

export interface ChatMessage {
  kind: "message";
  key: string;
  side: MessageSide;
  number: number;
  senderName: string;
  timeLabel: string;
  tone: StateTone;
  stateLabel: string;
  progress: string | undefined;
  body: string;
}

export interface ChatMarker {
  kind: "marker";
  key: string;
  text: string;
}

export type ChatEntry = ChatMessage | ChatMarker;

export interface ConversationViewState {
  conversationId: string;
  title: string;
  requesterName: string;
  peerName: string;
  tone: StateTone;
  stateLabel: string;
  metaText: string;
  brief: ConversationBrief | undefined;
  entries: ChatEntry[];
  threadId: string | undefined;
  canStop: boolean;
}

export function conversationTitle(requesterName: string, peerName: string): string {
  return `↔ ${requesterName} · ${peerName}`;
}

// Fields come from the /djt-connect brief template; a message without Goal and Done when is not a brief.
export function parseBrief(text: string | undefined): ConversationBrief | undefined {
  if (text === undefined) {
    return undefined;
  }
  const { body } = splitMessage(text);
  const fields = new Map<string, string>();
  const summaryLines: string[] = [];
  for (const line of body.split("\n")) {
    const fieldMatch = BRIEF_FIELD_PATTERN.exec(line.trim());
    if (fieldMatch !== null) {
      fields.set(fieldMatch[1].toLowerCase(), fieldMatch[2].trim());
    } else if (fields.size === 0) {
      summaryLines.push(line);
    }
  }
  const goal = fields.get("goal");
  const doneWhen = fields.get("done when");
  if (!goal || !doneWhen) {
    return undefined;
  }
  return {
    goal,
    writer: fields.get("writer") || undefined,
    doneWhen,
    mode: fields.get("mode") || undefined,
    summary: summaryLines.join("\n").trim(),
  };
}

export function conversationViewState(model: CommsModel, conversationId: string): ConversationViewState | undefined {
  const conversation = model.conversations.find((candidate) => candidate.id === conversationId);
  if (conversation === undefined) {
    return undefined;
  }
  const items = model.feed.filter((item) => item.conversationId === conversationId).sort((first, second) => first.atMs - second.atMs);
  const threads = model.threads.filter((thread) => thread.conversationId === conversationId);
  const latestThread = [...threads].sort((first, second) => second.lastActivityMs - first.lastActivityMs)[0];
  const openingItem = (latestThread === undefined ? undefined : firstItemOfThread(items, latestThread.id)) ?? items[0];
  const requester = openingItem?.from ?? conversation.participants[0];
  const peer = conversation.participants.find((participant) => participant.key !== requester.key) ?? conversation.participants[1];
  const brief = parseBrief(openingItem?.messageText);
  const metaParts = [brief?.mode, `${items.length} ${items.length === 1 ? "msg" : "msgs"}`];
  if (openingItem !== undefined) {
    metaParts.push(`opened ${clockTime(openingItem.atMs).slice(0, SHORT_CLOCK_LENGTH)}`);
  }
  return {
    conversationId,
    title: conversationTitle(requester.name, peer.name),
    requesterName: requester.name,
    peerName: peer.name,
    tone: stateTone(conversation.state),
    stateLabel: conversation.state,
    metaText: metaParts.filter(Boolean).join(" · "),
    brief,
    entries: chatEntries(items, threads, requester.key, openingItem?.key, brief),
    threadId: latestThread?.id,
    canStop: latestThread?.isOpen ?? false,
  };
}

function firstItemOfThread(items: readonly CommsFeedItem[], threadId: string): CommsFeedItem | undefined {
  return items.find((item) => item.threadId === threadId);
}

// Threads open with a marker before their first message and, once closed, end with one after their last.
export function chatEntries(
  items: readonly CommsFeedItem[],
  threads: readonly CommsThread[],
  requesterKey: string,
  briefItemKey: string | undefined,
  brief: ConversationBrief | undefined,
): ChatEntry[] {
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const lastItemKeyByThread = new Map<string, string>();
  items.forEach((item) => {
    if (item.threadId !== undefined) {
      lastItemKeyByThread.set(item.threadId, item.key);
    }
  });
  const openedThreads = new Set<string>();
  const entries: ChatEntry[] = [];
  items.forEach((item, index) => {
    const thread = item.threadId === undefined ? undefined : threadsById.get(item.threadId);
    if (thread !== undefined && !openedThreads.has(thread.id)) {
      openedThreads.add(thread.id);
      const mode = item.key === briefItemKey ? brief?.mode : parseBrief(item.messageText)?.mode;
      entries.push({ kind: "marker", key: `open:${thread.id}`, text: ["thread opened", mode].filter(Boolean).join(" · ") });
    }
    entries.push(chatMessage(item, index, requesterKey, item.key === briefItemKey ? brief : undefined));
    if (thread !== undefined && !thread.isOpen && lastItemKeyByThread.get(thread.id) === item.key) {
      entries.push({ kind: "marker", key: `close:${thread.id}`, text: `thread closed · ${thread.state}` });
    }
  });
  return entries;
}

function chatMessage(item: CommsFeedItem, index: number, requesterKey: string, brief: ConversationBrief | undefined): ChatMessage {
  const parts = item.messageText === undefined ? { progress: undefined, body: "" } : splitMessage(item.messageText);
  const progress = item.progress ?? parts.progress;
  let body = brief === undefined ? parts.body : brief.summary;
  if (body === "" && progress === undefined) {
    body = item.text;
  }
  return {
    kind: "message",
    key: item.key,
    side: item.from.key === requesterKey ? "right" : "left",
    number: item.messageNumber ?? index + 1,
    senderName: item.from.name,
    timeLabel: clockTime(item.atMs),
    tone: stateTone(item.state),
    stateLabel: item.state,
    progress,
    body,
  };
}
