import { HostSession } from "./hostSession";
import { HeldAsk } from "./phoneAsks";
import { withoutLayout } from "./promptTyping";
import { AskContent, HostedSession } from "./protocol";
import { visibleLine } from "./visibleText";

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const ANSWER_WAIT_MS = 5_000;
const POLL_MS = 50;

interface TrustQuestion {
  // The whole question, without spaces and at the very end of the screen. The sign in front of a choice is its cursor.
  // Words that the AI adds, such as a warning about this folder, make it another question, which only the terminal shows.
  pattern: RegExp;
  keyToYes: string;
  meaning: string;
}

const CLAUDE_QUESTION: TrustQuestion = {
  pattern: new RegExp(
    "^[\\s\\S]*Trustthisfolder\\?(?<folder>.+?)Filesherecanruncodewithoutasking\\.(?:Learnmore(?::https://code\\.claude\\.com/[\\w/-]*)?)?" +
      "(?<no>❯?)No,exit(?<yes>❯?)Yes,Itrustthisfolderentertoconfirm·esctocancel$",
  ),
  keyToYes: DOWN,
  meaning: "Files in this folder can run code on the computer without asking, now and in later sessions. Deny ends this session.",
};

// Codex leaves out the last hints on a narrow screen.
const CODEX_HINTS = "entercontinue(?:·escback)?(?:·ctrl\\+cquit)?$";

const CODEX_QUESTION: TrustQuestion = {
  pattern: new RegExp(
    "^[\\s\\S]*Folderaccess(?<folder>.+?)Trustthisfolder\\?Codexcanread,edit,andrunfileshere,subjecttoyourpermissionsettings\\." +
      "Foldersettingscanruncodeautomatically,evenwithoutamodelrequest\\.Continueonlyifyoutrustthesefiles\\.Yourtrustdecisionwillbesaved\\." +
      "(?<yes>›?)1\\.Trustandcontinue(?<no>›?)2\\.BacktoAgentCommandCenter" +
      CODEX_HINTS,
  ),
  keyToYes: UP,
  meaning:
    "Codex can read, edit and run files in this folder, subject to your permission settings. The folder's settings can run code " +
    "automatically, now and in later sessions. Deny ends this session.",
};

// Also a question that says more than the host has a card for. A small screen can cut off its first lines. A chat that
// quotes the question has a prompt box below it.
const CODEX_QUESTION_ON_SCREEN = new RegExp(`Trustthisfolder\\?Codexcanread[\\s\\S]*${CODEX_HINTS}`);

export function showsCodexTrustQuestion(screenText: string): boolean {
  return CODEX_QUESTION_ON_SCREEN.test(withoutLayout(screenText));
}

function questionOf(cli: string | undefined): TrustQuestion | undefined {
  if (cli === undefined) {
    return CLAUDE_QUESTION;
  }
  return cli === "codex" ? CODEX_QUESTION : undefined;
}

type Choice = "yes" | "no";
type Screen = Pick<HostSession, "screen" | "type" | "isStopping" | "end">;

export interface TrustQuestionsOptions {
  hostedSessions: () => HostedSession[];
  sessionOf: (sessionId: string) => HostSession;
  // An AI writes a file about its session only after the question, so a chat that quotes the question can't pass for it.
  hasStarted: (hosted: HostedSession) => boolean;
  isInFront: (session: HostSession) => boolean;
  hold: (session: HostSession, content: AskContent) => HeldAsk | undefined;
  // Runs once nothing else types into the session.
  inTurn: <Result>(session: HostSession, work: () => Promise<Result>) => Promise<Result>;
  log: (message: string) => void;
}

// Undefined also when the AI asks about another folder than this one.
export async function trustChoiceOn(session: Pick<HostSession, "screen">, folder: string, cli?: string): Promise<Choice | undefined> {
  const { groups } = questionOf(cli)?.pattern.exec(withoutLayout((await session.screen()).text)) ?? {};
  if (groups === undefined || groups.no === groups.yes || groups.folder.toLowerCase() !== withoutLayout(folder).toLowerCase()) {
    return undefined;
  }
  return groups.yes ? "yes" : "no";
}

// Presses Enter only while Yes is seen to be chosen, because Claude starts on No. It moves once: a slow AI would take
// a second press as a move back. While the question is drawn again, neither choice is marked for a moment.
async function chooseYes(session: Screen, folder: string, cli: string | undefined, keyToYes: string): Promise<boolean> {
  const deadlineMs = Date.now() + ANSWER_WAIT_MS;
  let hasMoved = false;
  while (Date.now() < deadlineMs) {
    const choice = await trustChoiceOn(session, folder, cli);
    if (session.isStopping) {
      return false;
    }
    if (choice === "yes") {
      session.type(ENTER);
      return true;
    }
    if (choice === "no" && !hasMoved) {
      session.type(keyToYes);
      hasMoved = true;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

function contentFor(folder: string, meaning: string): AskContent {
  const fields = [
    { name: "Folder", text: visibleLine(folder) },
    { name: "What it means", text: meaning },
  ];
  const shown = { toolName: "Trust this folder", folder: visibleLine(folder), agentName: null, fields };
  return { kind: "permission", ...shown, isCut: false, isFolderTrust: true };
}

// Before Claude or Codex starts in a folder for the first time, it asks in its terminal whether to trust it. No hook tells about that.
export class TrustQuestions {
  private readonly askedSessions = new WeakSet<HostSession>();
  // Kept, because the file of a running Claude can be out of reach for a moment.
  private readonly startedSessions = new WeakSet<HostSession>();
  private readonly held = new Map<HostSession, HeldAsk>();
  private readonly missedSessions = new WeakSet<HostSession>();

  constructor(private readonly options: TrustQuestionsOptions) {}

  async check(): Promise<void> {
    const { hostedSessions, sessionOf, hasStarted } = this.options;
    const askers = hostedSessions().filter(({ cli }) => questionOf(cli) !== undefined);
    askers.filter(hasStarted).forEach(({ sessionId }) => this.startedSessions.add(sessionOf(sessionId)));
    const sessions = new Set(askers.map(({ sessionId }) => sessionOf(sessionId)).filter((session) => !this.startedSessions.has(session)));
    const gone = [...this.held.keys()].filter((session) => !sessions.has(session));
    gone.forEach((session) => this.held.get(session)?.withdraw());
    await Promise.all([...sessions].map((session) => this.checkSession(session)));
  }

  private async checkSession(session: HostSession): Promise<void> {
    const { cwd: folder, cli } = session.describe() ?? {};
    const question = questionOf(cli);
    if (folder === undefined || question === undefined || (await trustChoiceOn(session, folder, cli)) === undefined) {
      this.miss(session);
      return;
    }
    this.missedSessions.delete(session);
    // Asked once: whoever moved it to the terminal answers it there.
    if (session.isStopping || this.askedSessions.has(session) || this.options.isInFront(session)) {
      return;
    }
    const held = this.options.hold(session, contentFor(folder, question.meaning));
    if (held !== undefined) {
      this.askedSessions.add(session);
      this.held.set(session, held);
      const allow = () => this.options.inTurn(session, () => chooseYes(session, folder, cli, question.keyToYes));
      void this.applyAnswer(session, held, allow).catch((error: Error) => this.options.log(`the trust question failed: ${error.name}`));
    }
  }

  // Once can be a question that is being drawn again. One that comes back later is asked again.
  private miss(session: HostSession): void {
    const held = this.held.get(session);
    if (held !== undefined && this.missedSessions.has(session)) {
      this.askedSessions.delete(session);
      held.withdraw();
    }
    this.missedSessions.add(session);
  }

  private async applyAnswer(session: HostSession, held: HeldAsk, allow: () => Promise<boolean>): Promise<void> {
    const decision = await held.decision;
    this.held.delete(session);
    if (decision?.kind === "deny") {
      session.end("a phone");
    } else if (decision?.kind === "allow" && !(await allow())) {
      this.askedSessions.delete(session);
      this.options.log("the trust question was allowed, but its terminal didn't take the answer");
    }
  }
}
