import { HostSession } from "./hostSession";
import { HeldAsk } from "./phoneAsks";
import { withoutLayout } from "./promptTyping";
import { AskContent, HostedSession } from "./protocol";
import { visibleLine } from "./visibleText";

const DOWN = "\x1b[B";
const ENTER = "\r";
const MOVE_TRIES = 4;
const MOVE_WAIT_MS = 1_000;
const POLL_MS = 50;
// Claude's question, without spaces and at the very end of the screen. The sign in front of a choice is its cursor.
const QUESTION = /Trustthisfolder\?[\s\S]*?(❯?)No,exit(❯?)Yes,Itrustthisfolderentertoconfirm·esctocancel$/;

type Choice = "yes" | "no";
type Screen = Pick<HostSession, "screen" | "type" | "isStopping" | "end">;

export interface TrustQuestionsOptions {
  hostedSessions: () => HostedSession[];
  sessionOf: (sessionId: string) => HostSession;
  // Claude writes this file about itself only after the question, so a chat that quotes the question can't pass for it.
  hasClaudeStarted: (hosted: HostedSession) => boolean;
  isInFront: (session: HostSession) => boolean;
  hold: (session: HostSession, content: AskContent) => HeldAsk | undefined;
  log: (message: string) => void;
}

export async function trustChoiceOn(session: Pick<HostSession, "screen">): Promise<Choice | undefined> {
  const [, noCursor, yesCursor] = QUESTION.exec(withoutLayout((await session.screen()).text)) ?? [];
  if (noCursor === yesCursor) {
    return undefined;
  }
  return yesCursor ? "yes" : "no";
}

async function waitForYes(session: Screen): Promise<void> {
  const deadlineMs = Date.now() + MOVE_WAIT_MS;
  while ((await trustChoiceOn(session)) === "no" && Date.now() < deadlineMs) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

// Presses Enter only while Yes is seen to be chosen, because Claude starts on No.
async function chooseYes(session: Screen): Promise<boolean> {
  for (let move = 0; move <= MOVE_TRIES; move++) {
    const choice = await trustChoiceOn(session);
    if (choice === undefined || session.isStopping) {
      return false;
    }
    if (choice === "yes") {
      session.type(ENTER);
      return true;
    }
    session.type(DOWN);
    await waitForYes(session);
  }
  return false;
}

function contentFor(folder: string): AskContent {
  const meaning = "Files in this folder can run code on the computer without asking. Deny ends this session.";
  const fields = [
    { name: "Folder", text: visibleLine(folder) },
    { name: "What it means", text: meaning },
  ];
  return { kind: "permission", toolName: "Trust this folder", folder: visibleLine(folder), agentName: null, fields, isCut: false };
}

// Before Claude starts in a folder for the first time, it asks in its terminal whether to trust it. No hook tells about that.
export class TrustQuestions {
  private readonly askedSessions = new WeakSet<HostSession>();
  private readonly held = new Map<HostSession, HeldAsk>();

  constructor(private readonly options: TrustQuestionsOptions) {}

  async check(): Promise<void> {
    const { hostedSessions, sessionOf, hasClaudeStarted } = this.options;
    const unstarted = hostedSessions().filter((hosted) => hosted.cli === undefined && !hasClaudeStarted(hosted));
    const sessions = new Set(unstarted.map(({ sessionId }) => sessionOf(sessionId)));
    const gone = [...this.held.keys()].filter((session) => !sessions.has(session));
    gone.forEach((session) => this.held.get(session)?.withdraw());
    await Promise.all([...sessions].map((session) => this.checkSession(session)));
  }

  private async checkSession(session: HostSession): Promise<void> {
    const choice = await trustChoiceOn(session);
    if (choice === undefined) {
      this.held.get(session)?.withdraw();
      return;
    }
    const folder = session.describe()?.cwd;
    // Asked once: whoever moved it to the terminal answers it there.
    if (folder === undefined || session.isStopping || this.askedSessions.has(session) || this.options.isInFront(session)) {
      return;
    }
    const held = this.options.hold(session, contentFor(folder));
    if (held !== undefined) {
      this.askedSessions.add(session);
      this.held.set(session, held);
      void this.applyAnswer(session, held).catch((error: Error) => this.options.log(`the trust question failed: ${error.name}`));
    }
  }

  private async applyAnswer(session: HostSession, held: HeldAsk): Promise<void> {
    const decision = await held.decision;
    this.held.delete(session);
    if (decision?.kind === "deny") {
      session.end();
    } else if (decision?.kind === "allow" && !(await chooseYes(session))) {
      this.options.log("the trust question was allowed, but its terminal didn't take the answer");
    }
  }
}
