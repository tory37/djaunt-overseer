import { ChatMessage, PhoneAi } from "./phoneProtocol";

const MAX_TEXT_CHARS = 64 * 1024;
const MAX_TOOL_CHARS = 8 * 1024;
const MAX_SUMMARY_CHARS = 200;
// The field that says what a tool call does, in the order the CLIs' tools are likely to have one.
const SUMMARY_FIELDS = ["description", "command", "cmd", "file_path", "path", "AbsolutePath", "CommandLine", "pattern", "query", "url", "prompt"];
const CLAUDE_NOTICE_TEXT = /^\s*<(?:local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|task-notification)>/;
const CLAUDE_TASK_NOTICE_TEXT = /^\s*<task-notification>/;
const CLAUDE_NOTICE_SUBTYPES = new Set(["compact_boundary", "informational", "api_error", "away_summary", "scheduled_task_fire", "local_command"]);
const CLAUDE_SIGN_IN_ERROR = "authentication_failed";
const CLAUDE_INTERRUPTION = "[Request interrupted by user";
const CODEX_CONTEXT_TEXT = /^\s*(?:<environment_context|# AGENTS\.md|<user_instructions|<image|<\/image>|<turn_aborted)/;

type Fields = Record<string, unknown>;
type WithoutBase<Message> = Message extends unknown ? Omit<Message, "id" | "atMs"> : never;
type Draft = WithoutBase<ChatMessage>;

function fieldsOf(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {};
}

function listOf(value: unknown): Fields[] {
  return Array.isArray(value) ? value.map(fieldsOf) : [];
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parsedOrText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function shortened(text: string, maxChars: number): { text: string; isTruncated?: true } {
  return text.length > maxChars ? { text: text.slice(0, maxChars), isTruncated: true } : { text };
}

function textMessage(kind: "user" | "assistant" | "notice", text: string): Draft[] {
  const trimmed = text.trim();
  return trimmed === "" ? [] : [{ kind, ...shortened(trimmed, MAX_TEXT_CHARS) }];
}

function toolCall(callId: string, name: string, input: unknown): Draft {
  const parsedInput = typeof input === "string" ? parsedOrText(input) : (input ?? {});
  const fields = fieldsOf(parsedInput);
  const action = SUMMARY_FIELDS.map((field) => fields[field]).find((value) => typeof value === "string" || Array.isArray(value));
  const summary = Array.isArray(action) ? action.join(" ") : stringOf(action ?? parsedInput);
  const inputText = typeof parsedInput === "string" ? parsedInput : JSON.stringify(parsedInput, null, 2);
  const { text, ...truncation } = shortened(inputText, MAX_TOOL_CHARS);
  const oneLineSummary = summary.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_CHARS);
  return { kind: "toolCall", callId, name, summary: oneLineSummary, input: text, ...truncation };
}

function toolResult(callId: string, text: string, isError: boolean): Draft {
  return { kind: "toolResult", callId, isError, ...shortened(text, MAX_TOOL_CHARS) };
}

function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  return listOf(content)
    .map((part) => stringOf(part.text) || (stringOf(part.type).includes("image") ? "[Image]" : ""))
    .filter((text) => text !== "")
    .join("\n");
}

function withoutTags(text: string): string {
  return text.replace(/<\/?[\w-]+>/g, "").replace(/\x1b\[[\d;]*m/g, "");
}

function taggedText(text: string, tag: string): string | undefined {
  const startTag = `<${tag}>`;
  const start = text.indexOf(startTag);
  const end = text.indexOf(`</${tag}>`, start);
  return start === -1 || end === -1 ? undefined : text.slice(start + startTag.length, end);
}

function claudeUserMessages(recordedText: string): Draft[] {
  const text = recordedText.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "");
  // Checked first: output can hold any text, and a command inside it is not the user's.
  if (CLAUDE_NOTICE_TEXT.test(text)) {
    const taskSummary = CLAUDE_TASK_NOTICE_TEXT.test(text) ? taggedText(text, "summary") : undefined;
    return textMessage("notice", taskSummary ?? withoutTags(text));
  }
  const commandName = taggedText(text, "command-name");
  if (commandName !== undefined) {
    return textMessage("user", `${commandName} ${taggedText(text, "command-args") ?? ""}`);
  }
  const shellInput = taggedText(text, "bash-input");
  if (shellInput !== undefined) {
    return textMessage("user", `! ${shellInput}`);
  }
  return textMessage(text.startsWith(CLAUDE_INTERRUPTION) ? "notice" : "user", text);
}

function claudeBlockMessages(recordType: "user" | "assistant", block: Fields): Draft[] {
  switch (block.type) {
    case "text":
      return recordType === "user" ? claudeUserMessages(stringOf(block.text)) : textMessage("assistant", stringOf(block.text));
    case "image":
      return textMessage("user", "[Image]");
    case "tool_use":
      return [toolCall(stringOf(block.id), stringOf(block.name), block.input)];
    case "tool_result":
      return [toolResult(stringOf(block.tool_use_id), contentText(block.content), block.is_error === true)];
    default:
      return [];
  }
}

function claudeMessages(record: Fields): Draft[] {
  if (record.isMeta === true || record.isSidechain === true || record.isCompactSummary === true) {
    return [];
  }
  switch (record.type) {
    case "system":
      return CLAUDE_NOTICE_SUBTYPES.has(stringOf(record.subtype)) ? textMessage("notice", withoutTags(stringOf(record.content))) : [];
    case "attachment": {
      const { type, commandMode, isMeta, prompt } = fieldsOf(record.attachment);
      return type === "queued_command" && commandMode === "prompt" && isMeta !== true ? claudeUserMessages(contentText(prompt)) : [];
    }
    case "user":
    case "assistant": {
      const { content } = fieldsOf(record.message);
      const blocks = typeof content === "string" ? [{ type: "text", text: content }] : listOf(content);
      const recordType = record.type;
      const messages = blocks.flatMap((block) => claudeBlockMessages(recordType, block));
      const needsSignIn = record.isApiErrorMessage === true && record.error === CLAUDE_SIGN_IN_ERROR;
      return needsSignIn ? messages.map((message) => (message.kind === "assistant" ? { ...message, needsSignIn } : message)) : messages;
    }
    default:
      return [];
  }
}

function codexToolOutput(payload: Fields): Draft {
  const output = typeof payload.output === "string" ? parsedOrText(payload.output) : payload.output;
  const { output: innerOutput, metadata } = fieldsOf(output);
  const exitCode = fieldsOf(metadata).exit_code;
  return toolResult(stringOf(payload.call_id), contentText(innerOutput ?? payload.output), typeof exitCode === "number" && exitCode !== 0);
}

function codexItemMessages(payload: Fields): Draft[] {
  switch (payload.type) {
    case "message": {
      if (payload.role === "assistant") {
        return textMessage("assistant", contentText(payload.content));
      }
      const typedParts = listOf(payload.content).filter((part) => !CODEX_CONTEXT_TEXT.test(stringOf(part.text)));
      return payload.role === "user" ? textMessage("user", contentText(typedParts)) : [];
    }
    case "function_call":
      return [toolCall(stringOf(payload.call_id), stringOf(payload.name), payload.arguments)];
    case "custom_tool_call":
      return [toolCall(stringOf(payload.call_id), stringOf(payload.name), payload.input)];
    case "function_call_output":
    case "custom_tool_call_output":
      return [codexToolOutput(payload)];
    default:
      return [];
  }
}

function codexMessages(record: Fields): Draft[] {
  const payload = fieldsOf(record.payload);
  if (record.type === "response_item") {
    return codexItemMessages(payload);
  }
  if (record.type !== "event_msg") {
    return [];
  }
  if (payload.type === "turn_aborted") {
    return textMessage("notice", "The turn was interrupted.");
  }
  return payload.type === "error" ? textMessage("notice", stringOf(payload.message)) : [];
}

function agyMessages(record: Fields): Draft[] {
  const stepIndex = Number(record.step_index);
  const text = stringOf(record.content);
  switch (record.type) {
    case "USER_INPUT":
      return textMessage("user", taggedText(text, "USER_REQUEST") ?? text);
    case "PLANNER_RESPONSE": {
      // The first call's result is the next step, the second call's the one after it.
      const calls = listOf(record.tool_calls).map((call, callIndex) =>
        toolCall(`step-${stepIndex + 1 + callIndex}`, stringOf(call.name), call.args),
      );
      return [...textMessage("assistant", text), ...calls];
    }
    case "GENERIC":
      return [toolResult(`step-${stepIndex}`, text, record.status === "ERROR")];
    case "SYSTEM_MESSAGE":
      return textMessage("notice", text);
    default:
      return [];
  }
}

const READ_RECORD: Record<PhoneAi, (record: Fields) => Draft[]> = { claude: claudeMessages, codex: codexMessages, agy: agyMessages };

// A transcript only grows, so a line's place in it names its messages for good.
export function chatMessagesOfLine(ai: PhoneAi, line: string, endOffsetBytes: number): ChatMessage[] {
  const record = fieldsOf(parsedOrText(line));
  const recordedAtMs = Date.parse(stringOf(record.timestamp) || stringOf(record.created_at));
  const atMs = Number.isNaN(recordedAtMs) ? null : recordedAtMs;
  return READ_RECORD[ai](record).map((draft, index) => ({ id: `${endOffsetBytes}.${index}`, atMs, ...draft }));
}
