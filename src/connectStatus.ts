import { CommsAlert, CommsModel } from "./commsModel";

export const OPEN_CONVERSATION_ACTION = "Open Conversation";
export const STOP_ACTION = "Stop";
const STATUS_BAR_ICON = "$(link)";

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

export function alertNotification(alert: CommsAlert): AlertNotification {
  const openActions = alert.conversationId === undefined ? [] : [OPEN_CONVERSATION_ACTION];
  const stopActions = alert.threadId === undefined ? [] : [STOP_ACTION];
  switch (alert.kind) {
    case "BLOCKED":
      return { severity: "warning", message: `Overseer: ${alert.text}. A person must act.`, actions: [...openActions, ...stopActions] };
    case "SILENT":
      return { severity: "info", message: `Overseer: ${alert.text}.`, actions: [...openActions, ...stopActions] };
    case "DONE":
      return { severity: "info", message: `Overseer: ${alert.text}.`, actions: openActions };
    case "MODE_MISMATCH":
      return {
        severity: "warning",
        message: `Overseer: ${alert.text} for approval in the receiving session. Check that session's terminal.`,
        actions: openActions,
      };
  }
}
