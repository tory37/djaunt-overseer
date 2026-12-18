import { CommsConversation, CommsFeedItem, CommsModel, CommsParticipant, CommsThread, ConversationState, sessionNameSlug } from "./commsModel";
import { isAgySession } from "./agyTranscript";
import { isCodexSession } from "./codexRollout";
import { AgentKind } from "./inboxThreads";
import { relativeAge } from "./jiraTicketsView";
import { LiveSession } from "./liveParse";

export const MAX_SWITCHBOARD_SESSIONS = 8;
export const MAX_FEED_ROWS = 50;
const STOP_SLASH_COMMAND = "/djt-connect stop";
// The thread id is typed into a terminal, so only plain folder names qualify.
const TYPABLE_THREAD_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const SHORT_SESSION_ID_LENGTH = 8;
const ENVELOPE_PATTERN = /^\[connect\b[^\]]*\]\s*$/;
const PROGRESS_LINE_PATTERN = /^progress:\s*(.*)$/i;
// Feed rows call out the states someone may need to act on; WORKING and plain messages show their text alone.
const FEED_CHIP_STATES: ReadonlySet<ConversationState> = new Set(["INPUT_REQUIRED", "BLOCKED", "DONE", "DECLINED", "STOPPED"]);

export type StateTone = "working" | "input" | "blocked" | "done" | "message";

export interface SwitchboardNode {
  key: string;
  name: string;
  agentKind: AgentKind;
  model?: string;
  isBusy: boolean;
  isLinked: boolean;
}

export interface SwitchboardEdge {
  conversationId: string;
  fromKey: string;
  toKey: string;
  tone: StateTone;
  isModeMismatch: boolean;
}

export interface ThreadRow {
  id: string;
  tone: StateTone;
  stateLabel: string;
  metaText: string;
  fromName: string;
  toName: string;
  progress: string;
  conversationId: string | undefined;
  isOpen: boolean;
  isStale: boolean;
}

export interface FeedRow {
  key: string;
  timeLabel: string;
  fromKey: string;
  fromName: string;
  toKey: string;
  toName: string;
  conversationId: string;
  chip: { tone: StateTone; label: string } | undefined;
  text: string;
}

export interface ConnectViewState {
  nodes: SwitchboardNode[];
  edges: SwitchboardEdge[];
  threads: ThreadRow[];
  feed: FeedRow[];
  activeConversationCount: number;
  unreadableSendNote: string | undefined;
  isEmpty: boolean;
  showsInstallHook: boolean;
}

export interface SessionLookups {
  hasTerminalHere: (sessionId: string) => boolean;
  overseerTitle: (sessionId: string) => string | undefined;
}

export interface ConnectViewInput extends Partial<SessionLookups> {
  model: CommsModel;
  liveSessions: readonly LiveSession[];
  isHookInstalled: boolean;
  nowMs: number;
}

const NO_SESSION_LOOKUPS: SessionLookups = { hasTerminalHere: () => false, overseerTitle: () => undefined };
const BACKGROUND_SESSION_KIND = "background";
// SendMessage to a subagent names it by its agent id, an "a" and 16 hex digits.
const SUBAGENT_ID_PATTERN = /^a[0-9a-f]{16}$/;
const AGENT_KIND_LABELS: Record<AgentKind, string> = { claude: "Claude", codex: "GPT", antigravity: "Antigravity" };

export type StopCheck = { canStop: true } | { canStop: false; reason: string };

export function stateTone(state: ConversationState): StateTone {
  switch (state) {
    case "WORKING":
      return "working";
    case "INPUT_REQUIRED":
      return "input";
    case "BLOCKED":
      return "blocked";
    case "DONE":
      return "done";
    default:
      return "message";
  }
}

export function connectViewState(input: ConnectViewInput): ConnectViewState {
  const { model, nowMs } = input;
  const activeConversations = model.conversations.filter((conversation) => conversation.active);
  const nodes = switchboardNodes(model.conversations, input.liveSessions, {
    hasTerminalHere: input.hasTerminalHere ?? NO_SESSION_LOOKUPS.hasTerminalHere,
    overseerTitle: input.overseerTitle ?? NO_SESSION_LOOKUPS.overseerTitle,
  });
  const shownKeys = new Set(nodes.map((node) => node.key));
  const edges = activeConversations.flatMap((conversation) => switchboardEdge(conversation, shownKeys));
  const isEmpty = model.conversations.length === 0 && model.threads.length === 0;
  return {
    nodes,
    edges,
    threads: model.threads.map((thread) => threadRow(thread, model.conversations, nowMs)),
    feed: model.feed.slice(0, MAX_FEED_ROWS).map(feedRow),
    activeConversationCount: activeConversations.length,
    unreadableSendNote: unreadableSendNote(model.unreadableSendCount),
    isEmpty,
    showsInstallHook: isEmpty && !input.isHookInstalled,
  };
}

export function unreadableSendNote(unreadableSendCount: number): string | undefined {
  if (unreadableSendCount === 0) {
    return undefined;
  }
  return `${unreadableSendCount} ${unreadableSendCount === 1 ? "message" : "messages"} too large to show`;
}

function switchboardEdge(conversation: CommsConversation, shownKeys: Set<string>): SwitchboardEdge[] {
  const [from, to] = conversation.participants;
  if (from.key === to.key || !shownKeys.has(from.key) || !shownKeys.has(to.key)) {
    return [];
  }
  return [
    {
      conversationId: conversation.id,
      fromKey: from.key,
      toKey: to.key,
      tone: stateTone(conversation.state),
      isModeMismatch: conversation.modeMismatch,
    },
  ];
}

// A node is a session that is open now, or a party to a live conversation; with many, only linked ones, then other talkers,
// then busy ones, up to the cap. Shown nodes sort by name so the ring keeps its order between updates.
export function switchboardNodes(
  conversations: readonly CommsConversation[],
  liveSessions: readonly LiveSession[],
  lookups: SessionLookups = NO_SESSION_LOOKUPS,
): SwitchboardNode[] {
  const liveById = new Map(liveSessions.map((liveSession) => [liveSession.sessionId, liveSession]));
  const linkedKeys = new Set(conversations.filter((conversation) => conversation.active).flatMap(participantKeys));
  const candidates = new Map<string, SwitchboardNode>();
  const addCandidate = (participant: CommsParticipant): void => {
    if (candidates.has(participant.key)) {
      return;
    }
    const liveSession = participant.sessionId === undefined ? undefined : liveById.get(participant.sessionId);
    let agentKind = participant.agentKind ?? "claude";
    if (liveSession !== undefined) {
      agentKind = liveAgentKind(liveSession);
    }
    const isLinked = linkedKeys.has(participant.key);
    if (!isShownSession(participant, liveSession, agentKind, isLinked, lookups)) {
      return;
    }
    const headerModel = participant.agentKind === agentKind ? participant.model : undefined;
    candidates.set(participant.key, {
      key: participant.key,
      name: nodeLabel(participant, liveSession, agentKind, lookups),
      agentKind,
      model: agentKind === "claude" ? undefined : liveSession?.model ?? headerModel,
      isBusy: liveSession !== undefined && isWorking(liveSession),
      isLinked,
    });
  };
  conversations.forEach((conversation) => conversation.participants.forEach(addCandidate));
  const talkerKeys = new Set(candidates.keys());
  for (const liveSession of liveSessions) {
    addCandidate({ key: liveSession.sessionId, sessionId: liveSession.sessionId, name: liveSession.name || liveSession.sessionId });
  }
  let shown = [...candidates.values()];
  if (shown.length > MAX_SWITCHBOARD_SESSIONS) {
    const rank = (node: SwitchboardNode): number => {
      if (node.isLinked) {
        return 0;
      }
      return talkerKeys.has(node.key) ? 1 : 2;
    };
    shown = shown
      .filter((node) => talkerKeys.has(node.key) || node.isBusy)
      .sort((first, second) => rank(first) - rank(second))
      .slice(0, MAX_SWITCHBOARD_SESSIONS);
  }
  return shown.sort((first, second) => first.name.localeCompare(second.name) || first.key.localeCompare(second.key));
}

// A Claude session with no live process is suspended or ended, so it never shows, not even from a live thread.
// Background subagents and unresolved names show only while in a live conversation. Other AIs also show while
// their terminal is open here or a turn runs.
function isShownSession(
  participant: CommsParticipant,
  liveSession: LiveSession | undefined,
  agentKind: AgentKind,
  isInLiveConversation: boolean,
  lookups: SessionLookups,
): boolean {
  const { sessionId } = participant;
  if (liveSession === undefined) {
    return isInLiveConversation && (sessionId === undefined || agentKind !== "claude");
  }
  if (liveSession.kind === BACKGROUND_SESSION_KIND) {
    return isInLiveConversation;
  }
  if (agentKind === "claude") {
    return true;
  }
  return isInLiveConversation || isWorking(liveSession) || lookups.hasTerminalHere(liveSession.sessionId);
}

// The Sessions tree's title, then the agent's own name, then its AI and a short id.
function nodeLabel(participant: CommsParticipant, liveSession: LiveSession | undefined, agentKind: AgentKind, lookups: SessionLookups): string {
  const { sessionId } = participant;
  const overseerTitle = sessionId === undefined ? undefined : lookups.overseerTitle(sessionId);
  const ownNames = [overseerTitle, liveSession?.name, participant.displayName, participant.name];
  const ownName = ownNames.find((name) => name !== undefined && name.trim() !== "" && !isSessionIdText(name, sessionId));
  return ownName ?? `${AGENT_KIND_LABELS[agentKind]} ${(sessionId ?? participant.name).slice(0, SHORT_SESSION_ID_LENGTH)}`;
}

function isSessionIdText(name: string, sessionId: string | undefined): boolean {
  if (SUBAGENT_ID_PATTERN.test(name)) {
    return true;
  }
  return sessionId !== undefined && (name === sessionId || name === sessionId.slice(0, SHORT_SESSION_ID_LENGTH));
}

function participantKeys(conversation: CommsConversation): string[] {
  return conversation.participants.map((participant) => participant.key);
}

function liveAgentKind(liveSession: LiveSession): AgentKind {
  if (isCodexSession(liveSession)) {
    return "codex";
  }
  return isAgySession(liveSession) ? "antigravity" : "claude";
}

// A session waiting for input with a background shell reads as busy, but it takes typed input.
export function isWorking(liveSession: LiveSession): boolean {
  return liveSession.status === "busy" && !liveSession.isWaitingWithBackgroundShell;
}

function threadRow(thread: CommsThread, conversations: readonly CommsConversation[], nowMs: number): ThreadRow {
  const lastMessage = thread.messages.at(-1);
  const firstMessage = thread.messages[0];
  const requester = threadRequester(thread, conversations);
  const peer = conversations
    .find((conversation) => conversation.id === thread.conversationId)
    ?.participants.find((participant) => participant.key !== requester?.key);
  return {
    id: thread.id,
    tone: stateTone(thread.state),
    stateLabel: thread.state,
    metaText: `${thread.messages.length} · ${relativeAge(thread.lastActivityMs, nowMs)}`,
    fromName: requester?.name ?? firstMessage?.from ?? "",
    toName: peer?.name ?? firstMessage?.to ?? "",
    progress: lastMessage?.progress || thread.summary || "",
    conversationId: thread.conversationId,
    isOpen: thread.isOpen,
    isStale: thread.isStale,
  };
}

// The requester sends a thread's first message; it is matched to its conversation side by key, name, or slug.
export function threadRequester(thread: CommsThread, conversations: readonly CommsConversation[]): CommsParticipant | undefined {
  const requesterName = thread.messages[0]?.from;
  const conversation = conversations.find((candidate) => candidate.id === thread.conversationId);
  if (requesterName === undefined || conversation === undefined) {
    return undefined;
  }
  const requesterSlug = sessionNameSlug(requesterName);
  return conversation.participants.find(
    (participant) =>
      participant.key === requesterName || participant.name === requesterName || sessionNameSlug(participant.name) === requesterSlug,
  );
}

function feedRow(item: CommsFeedItem): FeedRow {
  const chip = FEED_CHIP_STATES.has(item.state) ? { tone: stateTone(item.state), label: item.state } : undefined;
  return {
    key: item.key,
    timeLabel: clockTime(item.atMs),
    fromKey: item.from.key,
    fromName: item.from.name,
    toKey: item.to.key,
    toName: item.to.name,
    conversationId: item.conversationId,
    chip,
    text: item.summary || firstBodyLine(item.text),
  };
}

export function clockTime(atMs: number): string {
  const at = new Date(atMs);
  return [at.getHours(), at.getMinutes(), at.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":");
}

export interface MessageParts {
  progress: string | undefined;
  body: string;
}

// A /djt-connect message opens with an envelope line and a progress line; the rest is the body.
export function splitMessage(text: string): MessageParts {
  const lines = text.split("\n");
  let index = 0;
  if (ENVELOPE_PATTERN.test(lines[0]?.trim() ?? "")) {
    index = 1;
  }
  const progressMatch = PROGRESS_LINE_PATTERN.exec(lines[index]?.trim() ?? "");
  if (progressMatch !== null) {
    index += 1;
  }
  return { progress: progressMatch?.[1].trim() || undefined, body: lines.slice(index).join("\n").trim() };
}

function firstBodyLine(text: string): string {
  const { progress, body } = splitMessage(text);
  return body.split("\n").find((line) => line.trim() !== "")?.trim() ?? progress ?? "";
}

export function stopSlashCommand(threadId: string): string {
  return `${STOP_SLASH_COMMAND} ${threadId}`;
}

export function stopCheck(
  liveSession: LiveSession | undefined,
  hasTerminalHere: boolean,
  requesterName: string,
  threadId: string,
  isNonClaudeRequester = false,
): StopCheck {
  if (!TYPABLE_THREAD_ID_PATTERN.test(threadId)) {
    return { canStop: false, reason: "Its thread id has characters that can't be typed safely. Stop it from the requester's own terminal." };
  }
  if (isNonClaudeRequester) {
    return {
      canStop: false,
      reason: `${requesterName} isn't a Claude session, so it can't run Claude slash commands. Stop the thread through its djt-connect state file.`,
    };
  }
  if (liveSession === undefined) {
    return { canStop: false, reason: `${requesterName} isn't running, so nothing can type the stop.` };
  }
  if (!hasTerminalHere) {
    return { canStop: false, reason: `${requesterName} has no terminal in this window. Run ${stopSlashCommand(threadId)} in its own terminal.` };
  }
  if (liveSession.status === "background" || isWorking(liveSession)) {
    return { canStop: false, reason: `${requesterName} is busy. Typed input is lost while it works; try again when it is idle.` };
  }
  return { canStop: true };
}
