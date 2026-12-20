import { AskContent, AskDecision, AskField, AskQuestion, QuestionAnswer } from "./protocol";
import { visibleLine, visibleText } from "./visibleText";

const HOOK_EVENT_NAME = "PermissionRequest";
const QUESTION_TOOL = "AskUserQuestion";
// Claude ignores an allow for this tool that doesn't repeat its input.
const PLAN_TOOL = "ExitPlanMode";
const MAX_ASK_CHARS = 60_000;
const MAX_FIELDS = 60;
const MAX_LINE_CHARS = 1_000;
const MAX_QUESTIONS = 10;
const MAX_OPTIONS = 20;
const HALF_CHARACTER_AT_END = /[\ud800-\udbff]$/;
const ANSWER_SEPARATOR = ", ";

export interface PermissionRequest {
  toolName: string;
  toolInput: Record<string, unknown>;
  folder: string;
  agentName: string | null;
}

interface ClaudeQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string; preview?: string }[];
  multiSelect?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalText(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

export function parsePermissionRequest(hookInput: unknown): PermissionRequest | undefined {
  if (!isRecord(hookInput) || hookInput.hook_event_name !== HOOK_EVENT_NAME) {
    return undefined;
  }
  const { tool_name: toolName, tool_input: toolInput, cwd, agent_id: agentId, agent_type: agentType } = hookInput;
  if (typeof toolName !== "string" || !isRecord(toolInput)) {
    return undefined;
  }
  const agentName = typeof agentId === "string" ? (typeof agentType === "string" ? agentType : agentId) : null;
  return { toolName, toolInput, folder: typeof cwd === "string" ? cwd : "", agentName };
}

function isClaudeOption(value: unknown): boolean {
  return isRecord(value) && typeof value.label === "string" && isOptionalText(value.description) && isOptionalText(value.preview);
}

function isClaudeQuestion(value: unknown): value is ClaudeQuestion {
  if (!isRecord(value)) {
    return false;
  }
  const { question, header, options, multiSelect } = value;
  return (
    typeof question === "string" &&
    question !== "" &&
    isOptionalText(header) &&
    (multiSelect === undefined || typeof multiSelect === "boolean") &&
    Array.isArray(options) &&
    options.length <= MAX_OPTIONS &&
    options.every(isClaudeOption)
  );
}

// Claude takes the answers by question text, so two questions with the same text can't both be answered.
function questionsOf(toolInput: Record<string, unknown>): ClaudeQuestion[] | undefined {
  const { questions } = toolInput;
  const isAnswerable =
    Array.isArray(questions) &&
    questions.length > 0 &&
    questions.length <= MAX_QUESTIONS &&
    questions.every(isClaudeQuestion) &&
    new Set(questions.map(({ question }) => question)).size === questions.length;
  return isAnswerable ? questions : undefined;
}

function shownQuestion({ question, header = "", options, multiSelect = false }: ClaudeQuestion): AskQuestion {
  return {
    header: visibleLine(header),
    question: visibleText(question),
    options: options.map(({ label, description = "", preview }) => ({
      label: visibleLine(label),
      description: visibleText(description),
      ...(preview === undefined ? {} : { preview: visibleText(preview) }),
    })),
    isMultiSelect: multiSelect,
  };
}

function fieldText(value: unknown): string {
  return visibleText(typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? ""));
}

function shownFields(toolInput: Record<string, unknown>): { fields: AskField[]; isCut: boolean } {
  const entries = Object.entries(toolInput);
  let freeChars = MAX_ASK_CHARS;
  const fields = entries.slice(0, MAX_FIELDS).map(([name, value]): AskField => {
    const shownName = visibleLine(name);
    const text = fieldText(value);
    const isNameCut = shownName.length > MAX_LINE_CHARS;
    const isTextCut = text.length > freeChars;
    const field = { name: shownName.slice(0, MAX_LINE_CHARS), text: text.slice(0, freeChars).replace(HALF_CHARACTER_AT_END, "") };
    freeChars = Math.max(0, freeChars - field.text.length - field.name.length);
    return isNameCut || isTextCut ? { ...field, isCut: true } : field;
  });
  return { fields, isCut: entries.length > MAX_FIELDS || fields.some((field) => field.isCut === true) };
}

// Undefined means a phone can't show it whole or can't answer it, so it is asked in the terminal.
export function askContentOf(request: PermissionRequest): AskContent | undefined {
  const { toolName, toolInput } = request;
  const where = { folder: visibleLine(request.folder), agentName: request.agentName === null ? null : visibleLine(request.agentName) };
  if (Math.max(where.folder.length, where.agentName?.length ?? 0, toolName.length) > MAX_LINE_CHARS) {
    return undefined;
  }
  if (toolName !== QUESTION_TOOL) {
    return { kind: "permission", ...where, toolName: visibleLine(toolName), ...shownFields(toolInput) };
  }
  const questions = questionsOf(toolInput)?.map(shownQuestion);
  return questions === undefined || JSON.stringify(questions).length > MAX_ASK_CHARS ? undefined : { kind: "question", ...where, questions };
}

function answerText({ options }: ClaudeQuestion, { selected, text }: QuestionAnswer): string {
  const labels = selected.map((index) => options[index].label);
  return [...labels, ...(text === undefined ? [] : [text])].join(ANSWER_SEPARATOR);
}

export function areAnswersValid(answers: QuestionAnswer[], questions: Pick<AskQuestion, "options" | "isMultiSelect">[]): boolean {
  return (
    answers.length === questions.length &&
    answers.every(({ selected, text }, index) => {
      const { options, isMultiSelect } = questions[index];
      const answerCount = selected.length + (text === undefined ? 0 : 1);
      const areOffered = selected.every((option) => Number.isInteger(option) && option >= 0 && option < options.length);
      return areOffered && new Set(selected).size === selected.length && answerCount > 0 && (isMultiSelect || answerCount === 1);
    })
  );
}

function hookDecisionOf(decision: AskDecision, { toolName, toolInput }: PermissionRequest, content: AskContent): object | undefined {
  if (decision.kind === "deny") {
    return { behavior: "deny", ...(decision.message === undefined ? {} : { message: decision.message }) };
  }
  if (decision.kind === "allow" && content.kind === "permission" && !content.isCut) {
    return { behavior: "allow", ...(toolName === PLAN_TOOL ? { updatedInput: toolInput } : {}) };
  }
  const questions = decision.kind === "answer" && content.kind === "question" && areAnswersValid(decision.answers, content.questions) ? questionsOf(toolInput) : undefined;
  if (decision.kind !== "answer" || questions === undefined) {
    return undefined;
  }
  const answers = Object.fromEntries(questions.map((question, index) => [question.question, answerText(question, decision.answers[index])]));
  return { behavior: "allow", updatedInput: { ...toolInput, answers } };
}

// Empty text is no decision, and Claude then asks in its terminal.
export function hookOutputOf(decision: AskDecision | undefined, request: PermissionRequest, content: AskContent): string {
  const hookDecision = decision === undefined ? undefined : hookDecisionOf(decision, request, content);
  return hookDecision === undefined ? "" : JSON.stringify({ hookSpecificOutput: { hookEventName: HOOK_EVENT_NAME, decision: hookDecision } });
}