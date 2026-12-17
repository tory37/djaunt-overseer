import { CommsAlert, CommsModel } from "./commsModel";

export const OPEN_CONVERSATION_ACTION = "Open Conversation";
export const STOP_ACTION = "Stop";
const STATUS_BAR_ICON = "$(link)";
const MARKDOWN_LINK_SYNTAX_PATTERN = /[\\[\]()]/g;

export interface ConnectStatusBar {
  isVisible: boolean;
  text: string;
  tooltip: string;
  isWarning: boolean;
}

export type AlertSeverity = "info" | "warning";

export interface AlertNotification {
  severity: AlertSeverity;
  message: string;
  actions: string[];
}

export function connectStatusBar(model: CommsModel): ConnectStatusBar {
  const activeConversations = model.conversations.filter((conversation) => conversation.active);
  const isWarning = activeConversations.some((conversation) => conversation.state === "BLOCKED" || conversation.modeMismatch);
  const pairLines = activeConversations.map((conversation) => {
    const [first, second] = conversation.participants;
    const flags = [conversation.state, conversation.modeMismatch ? "mode mismatch" : ""].filter(Boolean).join(", ");
    return `${first.name} ↔ ${second.name} (${flags})`;
  });
  const count = activeConversations.length;
  const heading = `${count} active ${count === 1 ? "conversation" : "conversations"}. Click to open Connect.`;
  return {
    isVisible: count > 0,
    text: `${STATUS_BAR_ICON} ${count}`,
    tooltip: [heading, ...pairLines].join("\n"),
    isWarning,
  };
}

export function linkTooltip(peerNames: readonly string[]): string | undefined {
  return peerNames.length === 0 ? undefined : `talking to ${peerNames.join(", ")}`;
}

// Notifications render [text](target) as a link, and thread ids and session names come from agents.
export function escapeNotificationText(text: string): string {
  return text.replace(MARKDOWN_LINK_SYNTAX_PATTERN, (character) => `\\${character}`);
}

export function alertNotification(alert: CommsAlert): AlertNotification {
  const alertText = escapeNotificationText(alert.text);
  const openActions = alert.conversationId === undefined ? [] : [OPEN_CONVERSATION_ACTION];
  const stopActions = alert.threadId === undefined ? [] : [STOP_ACTION];
  switch (alert.kind) {
    case "BLOCKED":
      return { severity: "warning", message: `Overseer: ${alertText}. A person must act.`, actions: [...openActions, ...stopActions] };
    case "SILENT":
      return { severity: "info", message: `Overseer: ${alertText}.`, actions: [...openActions, ...stopActions] };
    case "DONE":
      return { severity: "info", message: `Overseer: ${alertText}.`, actions: openActions };
    case "MODE_MISMATCH":
      return {
        severity: "warning",
        message: `Overseer: ${alertText} for approval in the receiving session. Check that session's terminal.`,
        actions: openActions,
      };
  }
}
