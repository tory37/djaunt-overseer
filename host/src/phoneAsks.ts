import { randomUUID } from "crypto";
import { HostSession } from "./hostSession";
import { areAnswersValid } from "./permissionRequest";
import { AskOutcome, PhoneAsk, PhoneError } from "./phoneProtocol";
import { withoutKeyPresses } from "./promptTyping";
import { AskContent, AskDecision, QuestionAnswer } from "./protocol";

const MAX_HELD_ASKS = 16;
const MAX_REPLY_CHARS = 4_000;

export interface HeldAsk {
  // Undefined means no decision.
  decision: Promise<AskDecision | undefined>;
  withdraw(): void;
}

interface PendingAsk {
  askId: string;
  session: HostSession;
  content: AskContent;
  askedAtMs: number;
  limitTimer: NodeJS.Timeout;
  reminderTimer: NodeJS.Timeout;
  isNotified: boolean;
  settle: (decision: AskDecision | undefined) => void;
}

export interface PhoneAsksOptions {
  holdLimitMs: number;
  reminderMs: number;
  phoneReturnMs: number;
  isPhoneConnected: () => boolean;
  // A phone that isn't connected can still be told to come and answer.
  canNotifyPhone: () => boolean;
  // Whether at least one phone was told.
  notifyPhones: (sessionId: string) => Promise<boolean>;
  sessionIdOf: (session: HostSession) => string;
  onChange: () => void;
  onClosed: (closed: { askId: string; sessionId: string; outcome: AskOutcome }, content: AskContent) => void;
}

function replyFrom(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const reply = typeof value === "string" ? withoutKeyPresses(value).trim() : undefined;
  if (reply === undefined || reply.length > MAX_REPLY_CHARS) {
    throw new PhoneError("badRequest", `A reply is text of up to ${MAX_REPLY_CHARS} characters`);
  }
  return reply || undefined;
}

function answersFrom(value: unknown): QuestionAnswer[] {
  const answers = Array.isArray(value) ? value : [];
  return answers.map((answer: unknown) => {
    const { selected, text } = (answer ?? {}) as { selected?: unknown; text?: unknown };
    const reply = replyFrom(text);
    return { selected: Array.isArray(selected) ? selected : [], ...(reply === undefined ? {} : { text: reply }) };
  });
}

export function askDecisionFrom(body: Record<string, unknown>, content: AskContent): AskDecision {
  if (body.decision === "deny") {
    const message = replyFrom(body.message);
    return { kind: "deny", ...(message === undefined ? {} : { message }) };
  }
  if (body.decision === "allow" && content.kind === "permission") {
    if (content.isCut) {
      throw new PhoneError("askTooLong", "The request is too long to show here. Open the terminal to allow it.");
    }
    return { kind: "allow" };
  }
  const answers = body.decision === "answer" && content.kind === "question" ? answersFrom(body.answers) : undefined;
  if (answers === undefined || content.kind !== "question" || !areAnswersValid(answers, content.questions)) {
    throw new PhoneError("badRequest", "That doesn't answer the request");
  }
  return { kind: "answer", answers };
}

const OUTCOME_BY_DECISION: Record<AskDecision["kind"], AskOutcome> = { allow: "allowed", deny: "denied", answer: "answered" };

// What Claude asks while someone may answer from a phone. Only answer() gives a decision. Every other end leaves the question to the terminal.
export class PhoneAsks {
  private readonly pending = new Map<string, PendingAsk>();
  private phoneReturnTimer: NodeJS.Timeout | undefined;

  constructor(private readonly options: PhoneAsksOptions) {}

  hold(session: HostSession, content: AskContent): HeldAsk | undefined {
    if (!this.isPhoneInReach() || session.isStopping || this.pending.size >= MAX_HELD_ASKS) {
      return undefined;
    }
    const askId = randomUUID();
    let settle: PendingAsk["settle"] = () => undefined;
    const decision = new Promise<AskDecision | undefined>((resolve) => (settle = resolve));
    const limitTimer = setTimeout(() => this.close(askId, "expired"), this.options.holdLimitMs);
    const reminderTimer = this.remindLater(askId);
    this.pending.set(askId, { askId, session, content, askedAtMs: Date.now(), limitTimer, reminderTimer, isNotified: false, settle });
    this.options.onChange();
    this.notifyIfUnseen();
    return { decision, withdraw: () => this.close(askId, "withdrawn") };
  }

  // Why hold() would give nothing for this session.
  whyNotHeld(session: HostSession): string {
    if (session.isStopping) {
      return "the session is ending";
    }
    return this.pending.size >= MAX_HELD_ASKS ? "too many questions are open" : "no phone can be reached";
  }

  list(): PhoneAsk[] {
    return [...this.pending.values()].map(({ askId, session, content, askedAtMs }) => ({
      askId,
      sessionId: this.options.sessionIdOf(session),
      askedAtMs,
      ...content,
    }));
  }

  isWaiting(session: HostSession): boolean {
    return [...this.pending.values()].some((ask) => ask.session === session);
  }

  answer(session: HostSession, askId: string, body: Record<string, unknown>): void {
    const ask = this.pending.get(askId);
    if (ask === undefined || ask.session !== session || session.isStopping) {
      throw new PhoneError("askGone", "That was answered already, or Claude no longer waits for it.");
    }
    const decision = askDecisionFrom(body, ask.content);
    this.close(askId, OUTCOME_BY_DECISION[decision.kind], decision);
  }

  release(session: HostSession, outcome: AskOutcome): void {
    const asks = [...this.pending.values()].filter((ask) => ask.session === session);
    asks.forEach(({ askId }) => this.close(askId, outcome));
  }

  releaseAll(): void {
    clearTimeout(this.phoneReturnTimer);
    [...this.pending.keys()].forEach((askId) => this.close(askId, "movedToTerminal"));
  }

  // A phone that lost its signal for a moment finds the question again. One that is gone for longer is told about it, or the terminal gets it.
  phonesChanged(): void {
    clearTimeout(this.phoneReturnTimer);
    if (!this.options.isPhoneConnected()) {
      this.phoneReturnTimer = setTimeout(() => (this.isPhoneInReach() ? this.notifyIfUnseen() : this.releaseAll()), this.options.phoneReturnMs);
    }
  }

  private isPhoneInReach(): boolean {
    return this.options.isPhoneConnected() || this.options.canNotifyPhone();
  }

  private notifyIfUnseen(): void {
    if (this.options.isPhoneConnected()) {
      return;
    }
    for (const ask of this.pending.values()) {
      if (!ask.isNotified) {
        void this.notifyOf(ask);
      }
    }
  }

  private remindLater(askId: string): NodeJS.Timeout {
    return setTimeout(() => void this.remindOf(askId), this.options.reminderMs);
  }

  // One reminder has to arrive. It waits while a phone has the question on its screen, and a failed one is sent again.
  private async remindOf(askId: string): Promise<void> {
    const ask = this.pending.get(askId);
    if (ask === undefined) {
      return;
    }
    const isSent = !this.options.isPhoneConnected() && (await this.options.notifyPhones(this.options.sessionIdOf(ask.session)));
    if (!isSent && this.pending.has(askId)) {
      ask.reminderTimer = this.remindLater(askId);
    }
  }

  // Claude never waits for a phone that nobody could tell.
  private async notifyOf(ask: PendingAsk): Promise<void> {
    ask.isNotified = true;
    ask.isNotified = await this.options.notifyPhones(this.options.sessionIdOf(ask.session));
    if (!ask.isNotified && !this.options.isPhoneConnected()) {
      this.close(ask.askId, "movedToTerminal");
    }
  }

  private close(askId: string, outcome: AskOutcome, decision?: AskDecision): void {
    const ask = this.pending.get(askId);
    if (ask === undefined) {
      return;
    }
    this.pending.delete(askId);
    clearTimeout(ask.limitTimer);
    clearTimeout(ask.reminderTimer);
    ask.settle(decision);
    this.options.onClosed({ askId, sessionId: this.options.sessionIdOf(ask.session), outcome }, ask.content);
    this.options.onChange();
  }
}