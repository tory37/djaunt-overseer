export const MAX_EVENT_TEXT_CHARS = 4000;
const SEND_MESSAGE_TOOL_NAME = "SendMessage";

export interface CommsSendEvent {
  atMs: number;
  fromSessionId: string;
  fromPermissionMode: string | undefined;
  to: string;
  summary: string | undefined;
  text: string;
  wantsIdleNotice: boolean;
  msgId: string | undefined;
  delivered: boolean;
}

type JsonObject = Record<string, unknown>;

export function parseCommsEvents(eventsText: string): CommsSendEvent[] {
  const sendEvents: CommsSendEvent[] = [];
  for (const line of eventsText.split("\n")) {
    const sendEvent = parseCommsEventLine(line);
    if (sendEvent !== undefined) {
      sendEvents.push(sendEvent);
    }
  }
  return sendEvents;
}

// Blank, cut-off, and non-SendMessage lines come back undefined.
export function parseCommsEventLine(line: string): CommsSendEvent | undefined {
  if (line.trim() === "") {
    return undefined;
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isJsonObject(envelope) || typeof envelope.ts !== "number" || !isJsonObject(envelope.payload)) {
    return undefined;
  }
  const payload = envelope.payload;
  const toolInput = payload.tool_input;
  if (payload.tool_name !== SEND_MESSAGE_TOOL_NAME || typeof payload.session_id !== "string" || !isJsonObject(toolInput)) {
    return undefined;
  }
  if (typeof toolInput.to !== "string" || toolInput.to === "") {
    return undefined;
  }
  const toolResponse = isJsonObject(payload.tool_response) ? payload.tool_response : {};
  return {
    atMs: envelope.ts,
    fromSessionId: payload.session_id,
    fromPermissionMode: optionalString(payload.permission_mode),
    to: toolInput.to,
    summary: optionalString(toolInput.summary),
    text: messageText(toolInput.message ?? toolInput.content),
    wantsIdleNotice: toolInput.notify_when_idle === true,
    msgId: optionalString(toolResponse.msg_id),
    delivered: toolResponse.success === true,
  };
}

// A protocol message arrives as an object; it shows as its JSON.
function messageText(message: unknown): string {
  let fullText = "";
  if (typeof message === "string") {
    fullText = message;
  } else if (message !== undefined && message !== null) {
    fullText = JSON.stringify(message);
  }
  return fullText.length > MAX_EVENT_TEXT_CHARS ? `${fullText.slice(0, MAX_EVENT_TEXT_CHARS)}…` : fullText;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
