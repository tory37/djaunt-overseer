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
// Claude's whole question, without spaces and at the very end of the screen. The sign in front of a choice is its cursor.
// Words that Claude adds, such as a warning about this folder, make it another question, which only the terminal shows.
const QUESTION = new RegExp(
  "^[\\s\\S]*Trustthisfolder\\?(.+?)Filesherecanruncodewithoutasking\\.(?:Learnmore(?::https://code\\.claude\\.com/[\\w/-]*)?)?" +
    "(❯?)No,exit(❯?)Yes,Itrustthisfolderentertoconfirm·esctocancel$",
);

type Choice = "yes" | "no";
type Screen = Pick<HostSession, "screen" | "type" | "isStopping" | "end">;

export interface TrustQuestionsOptions {
  hostedSessions: () => HostedSession[];
  sessionOf: (sessionId: string) => HostSession;
  // Claude writes a file about itself only after the question, so a chat that quotes the question can't pass for it.
  hasClaudeStarted: (hosted: HostedSession) => boolean;
  isInFront: (session: HostSession) => boolean;
  hold: (session: HostSession, content: AskContent) => HeldAsk | undefined;
  log: (message: string) => void;
}

// Undefined also when Claude asks about another folder than this one.
export async function trustChoiceOn(session: Pick<HostSession, "screen">, folder: string): Promise<Choice | undefined> {
  const [, askedFolder, noCursor, yesCursor] = QUESTION.exec(withoutLayout((await session.screen()).text)) ?? [];
  if (noCursor === yesCursor || askedFolder?.toLowerCase() !== withoutLayout(folder).toLowerCase()) {
    return undefined;
  }
  return yesCursor ? "yes" : "no";
}

async function waitForYes(session: Screen, folder: string): Promise<void> {
  const deadlineMs = Date.now() + MOVE_WAIT_MS;
  while ((await trustChoiceOn(session, folder)) === "no" && Date.now() < deadlineMs) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

// Presses Enter only while Yes is seen to be chosen, because Claude starts on No.
async function chooseYes(session: Screen, folder: string): Promise<boolean> {
  for (let move = 0; move <= MOVE_TRIES; move++) {
    const choice = await trustChoiceOn(session, folder);
    if (choice === undefined || session.isStopping) {
      return false;
    }
    if (choice === "yes") {
      session.type(ENTER);
      return true;
    }
    session.type(DOWN);
    await waitForYes(session, folder);
  }
  return false;
}

function contentFor(folder: string): AskContent {
  const meaning = "Files in this folder can run code on the computer without asking, now and in later sessions. Deny ends this session.";
  const fields = [
    { name: "Folder", text: visibleLine(folder) },
    { name: "What it means", text: meaning },
  ];
  const shown = { toolName: "Trust this folder", folder: visibleLine(folder), agentName: null, fields };
  return { kind: "permission", ...shown, isCut: false, isFolderTrust: true };
}

// Before Claude starts in a folder for the first time, it asks in its terminal whether to trust it. No hook tells about that.
export class TrustQuestions {
  private readonly askedSessions = new WeakSet<HostSession>();
  // Kept, because the file of a running Claude can be out of reach for a moment.
  private readonly startedSessions = new WeakSet<HostSession>();
  private readonly held = new Map<HostSession, HeldAsk>();

  constructor(private readonly options: TrustQuestionsOptions) {}

  async check(): Promise<void> {
    const { hostedSessions, sessionOf, hasClaudeStarted } = this.options;
    const claudes = hostedSessions().filter(({ cli }) => cli === undefined);
    claudes.filter(hasClaudeStarted).forEach(({ sessionId }) => this.startedSessions.add(sessionOf(sessionId)));
    const sessions = new Set(claudes.map(({ sessionId }) => sessionOf(sessionId)).filter((session) => !this.startedSessions.has(session)));
    const gone = [...this.held.keys()].filter((session) => !sessions.has(session));
    gone.forEach((session) => this.held.get(session)?.withdraw());
    await Promise.all([...sessions].map((session) => this.checkSession(session)));
  }

  private async checkSession(session: HostSession): Promise<void> {
    const folder = session.describe()?.cwd;
    if (folder === undefined || (await trustChoiceOn(session, folder)) === undefined) {
      this.held.get(session)?.withdraw();
      return;
    }
    // Asked once: whoever moved it to the terminal answers it there.
    if (session.isStopping || this.askedSessions.has(session) || this.options.isInFront(session)) {
      return;
    }
    const held = this.options.hold(session, contentFor(folder));
    if (held !== undefined) {
      this.askedSessions.add(session);
      this.held.set(session, held);
      void this.applyAnswer(session, folder, held).catch((error: Error) => this.options.log(`the trust question failed: ${error.name}`));
    }
  }

  private async applyAnswer(session: HostSession, folder: string, held: HeldAsk): Promise<void> {
    const decision = await held.decision;
    this.held.delete(session);
    if (decision?.kind === "deny") {
      session.end();
    } else if (decision?.kind === "allow" && !(await chooseYes(session, folder))) {
      this.options.log("the trust question was allowed, but its terminal didn't take the answer");
    }
  }
}
