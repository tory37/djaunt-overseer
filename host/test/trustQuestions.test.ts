import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../src/hostConnection";
import { PhoneAsk, PhoneSession } from "../src/phoneProtocol";
import { trustChoiceOn, TrustQuestions } from "../src/trustQuestions";
import { LiveSocket, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const TERMINAL_SIZE = { cols: 60, rows: 30 };
const TAB_PID = 4242;

describe("the trust question on a screen", () => {
  const FOLDER = "C:\\Code\\my project";
  const END = "\n \u276f No, exit\n   Yes, I trust this folder\n\n enter to confirm \u00b7 esc to cancel\n";
  const choiceOn = (text: string) => trustChoiceOn({ screen: async () => ({ text }) as never }, FOLDER);
  const question = (folder: string, rest = "Learn more: https://code.claude.com/docs/en/permissions") =>
    `Trust this folder?\n\n ${folder}\n\n Files here can run code without asking. ${rest}\n${END}`;

  it("is known when it is wide, wrapped or written in other case", async () => {
    expect(await choiceOn(question(FOLDER))).toBe("no");
    expect(await choiceOn(question("\u2502 c:\\code\\my\n \u2502 project", "\n Learn more"))).toBe("no");
    expect(await choiceOn(question(FOLDER).replace("\u276f No", "  No").replace("  Yes", "\u276f Yes"))).toBe("yes");
  });

  it("is left to the terminal when it names another folder or says more", async () => {
    expect(await choiceOn(question(`${FOLDER}-other`))).toBeUndefined();
    expect(await choiceOn(question("C:\\Code"))).toBeUndefined();
    expect(await choiceOn(question(FOLDER, "This folder has hooks. Learn more"))).toBeUndefined();
    expect(await choiceOn(`${question(FOLDER)}\n> `)).toBeUndefined();
  });
});

describe("Codex's trust question on a screen", () => {
  const FOLDER = "D:\\projects\\recipes";
  const choiceOn = (text: string, folder = FOLDER) => trustChoiceOn({ screen: async () => ({ text }) as never }, folder, "codex");
  const question = (folder = FOLDER) => `
  Folder access
  ${folder}

  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings
  can run code automatically, even without a model request. Continue only if you trust these files. Your trust
  decision will be saved.

\u203a 1. Trust and continue
  2. Back to Agent Command Center

  enter continue \u00b7 esc back \u00b7 ctrl+c quit
`;
  const onSecond = question().replace("\u203a 1.", "  1.").replace("  2.", "\u203a 2.");

  it("is known with the cursor on either choice", async () => {
    expect(await choiceOn(question())).toBe("yes");
    expect(await choiceOn(onSecond)).toBe("no");
    expect(await choiceOn(question("d:\\Projects\\rec\n  ipes"))).toBe("yes");
  });

  it("is left to the terminal when it names another folder, says more, or isn't the last thing on the screen", async () => {
    expect(await choiceOn(question("D:\\projects"))).toBeUndefined();
    expect(await choiceOn(question(`${FOLDER}-old`))).toBeUndefined();
    expect(await choiceOn(question().replace("decision will", "decision for all folders will"))).toBeUndefined();
    expect(await choiceOn(question().replace("  2. Back", "  2. Trust the parent folder\n  3. Back"))).toBeUndefined();
    expect(await choiceOn(`${question()}\n\u203a `)).toBeUndefined();
    expect(await choiceOn(question().replace("\u203a", " "))).toBeUndefined();
    expect(await choiceOn(onSecond.replace("  1.", "\u203a 1."))).toBeUndefined();
  });

  it("is allowed with one move up and Enter when the cursor is on the second choice", async () => {
    let text = onSecond;
    const typedKeys: string[] = [];
    const type = (key: string) => {
      typedKeys.push(key);
      if (key === "\x1b[A") {
        setTimeout(() => (text = question()), 200);
      }
    };
    const session = { isStopping: false, describe: () => ({ cwd: FOLDER, cli: "codex" }), screen: async () => ({ text }), type, end: () => undefined };
    const questions = new TrustQuestions({
      hostedSessions: () => [{ sessionId: "s", cli: "codex" } as never],
      sessionOf: () => session as never,
      hasStarted: () => false,
      isInFront: () => false,
      log: () => undefined,
      hold: () => ({ decision: Promise.resolve({ kind: "allow" }), withdraw: () => undefined }),
      inTurn: (_session, work) => work(),
    });
    await questions.check();
    await waitUntil(() => typedKeys.includes("\r"), "Enter");
    expect(typedKeys).toEqual(["\x1b[A", "\r"]);
  });

  it("is never taken for another AI's question", async () => {
    const screen = { screen: async () => ({ text: question() }) as never };
    expect(await trustChoiceOn(screen, FOLDER)).toBeUndefined();
    expect(await trustChoiceOn(screen, FOLDER, "agy")).toBeUndefined();
  });
});

describe("a trust question on a slow or half-drawn screen", () => {
  const FOLDER = "C:\\Code\\app";
  const shown = (no: string, yes: string) =>
    `Trust this folder? ${FOLDER} Files here can run code without asking. Learn more ${no} No, exit ${yes} Yes, I trust this folder enter to confirm \u00b7 esc to cancel`;
  const ON_NO = shown("\u276f", "");
  const ON_YES = shown("", "\u276f");
  const HALF_DRAWN = shown("", "");
  type Answer = { kind: "allow" } | undefined;
  let text: string;
  let onDown: () => void;
  let typedKeys: string[];
  let withdrawn: number;
  let answers: ((decision: Answer) => void)[];
  let questions: TrustQuestions;
  let earlierTyping: Promise<void>;

  function hold() {
    let settle: (decision: Answer) => void = () => undefined;
    const decision = new Promise<Answer>((resolve) => (settle = resolve));
    answers.push(settle);
    const withdraw = () => {
      withdrawn += 1;
      settle(undefined);
    };
    return { decision, withdraw };
  }

  beforeEach(() => {
    text = ON_NO;
    onDown = () => undefined;
    typedKeys = [];
    withdrawn = 0;
    answers = [];
    earlierTyping = Promise.resolve();
    const type = (key: string) => {
      typedKeys.push(key);
      if (key === "\x1b[B") {
        onDown();
      }
    };
    const session = { isStopping: false, describe: () => ({ cwd: FOLDER }), screen: async () => ({ text }), type, end: () => undefined };
    questions = new TrustQuestions({
      hostedSessions: () => [{ sessionId: "s" } as never],
      sessionOf: () => session as never,
      hasStarted: () => false,
      isInFront: () => false,
      log: () => undefined,
      hold,
      inTurn: (_session, work) => earlierTyping.then(work),
    });
  });

  it("types nothing before the typing that came first is done", async () => {
    let finishEarlierTyping: () => void = () => undefined;
    earlierTyping = new Promise((resolve) => (finishEarlierTyping = resolve));
    text = ON_YES;
    await questions.check();
    answers[0]({ kind: "allow" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(typedKeys).toEqual([]);
    finishEarlierTyping();
    await waitUntil(() => typedKeys.length > 0, "Enter");
    expect(typedKeys).toEqual(["\r"]);
  });

  it("moves once and waits for Yes, however long Claude takes to draw it", async () => {
    onDown = () => {
      text = HALF_DRAWN;
      setTimeout(() => (text = ON_NO), 300);
      setTimeout(() => (text = ON_YES), 1_500);
    };
    await questions.check();
    answers[0]({ kind: "allow" });
    await waitUntil(() => typedKeys.length === 2, "Enter");
    expect(typedKeys).toEqual(["\x1b[B", "\r"]);
  });

  it("asks again when the terminal doesn't take the answer, and never presses Enter on No", async () => {
    await questions.check();
    answers[0]({ kind: "allow" });
    await new Promise((resolve) => setTimeout(resolve, 5_400));
    expect(typedKeys).toEqual(["\x1b[B"]);
    await questions.check();
    expect(answers).toHaveLength(2);
  });

  it("keeps its card through one half-drawn screen, and asks again when the question comes back", async () => {
    await questions.check();
    text = HALF_DRAWN;
    await questions.check();
    text = ON_NO;
    await questions.check();
    expect(withdrawn).toBe(0);
    text = "";
    await questions.check();
    await questions.check();
    expect(withdrawn).toBe(1);
    text = ON_NO;
    await questions.check();
    expect(answers).toHaveLength(2);
  });
});

describe("Claude's question whether to trust a folder", () => {
  let rig: PhoneRig;
  let phone: Phone;
  let live: LiveSocket;

  beforeEach(async () => {
    rig = await PhoneRig.start();
    await rig.publish({});
    fs.writeFileSync(path.join(rig.project, ".untrusted"), "");
    phone = await rig.pair();
    live = await phone.live();
  });

  afterEach(() => rig.stop());

  const trustNotes = () => rig.notes().flatMap(({ trust }) => trust ?? []);
  const typed = () => rig.notes().map((note) => note.typed ?? "").join("");
  const pendingAsks = async (): Promise<PhoneAsk[]> => (await phone.get("/v1/asks")).body.asks;

  async function askOf(sessionId: string): Promise<PhoneAsk> {
    const { asks } = await live.sees("asks", (event) => event.asks.some((ask: PhoneAsk) => ask.sessionId === sessionId));
    return asks.find((ask: PhoneAsk) => ask.sessionId === sessionId);
  }

  it("reaches the phone, and Allow starts Claude", async () => {
    const { body } = await phone.startSession();
    const ask = await askOf(body.sessionId);
    expect(ask).toMatchObject({ kind: "permission", toolName: "Trust this folder", folder: rig.project, isCut: false, isFolderTrust: true });
    expect((ask as { fields: object[] }).fields[0]).toEqual({ name: "Folder", text: rig.project });
    expect((await phone.prompt(body.sessionId, "hello")).body.message).toContain("Answer it first");
    expect((await phone.answer(ask, { decision: "allow" })).status).toBe(200);
    await waitUntil(() => trustNotes().length > 0, "the answer");
    expect(trustNotes()).toEqual(["yes"]);
    expect(typed()).toBe("\x1b[B\r");
    expect(await pendingAsks()).toEqual([]);
    expect((await phone.prompt(body.sessionId, "hello")).status).toBe(200);
  });

  it("takes a prompt that was sent right behind Allow, once Claude has started", async () => {
    const { body } = await phone.startSession();
    const ask = await askOf(body.sessionId);
    const [allowed, prompted] = await Promise.all([phone.answer(ask, { decision: "allow" }), phone.prompt(body.sessionId, "hello")]);
    expect(allowed.status).toBe(200);
    await waitUntil(() => trustNotes().length > 0, "the answer");
    expect(trustNotes()).toEqual(["yes"]);
    expect([200, 409]).toContain(prompted.status);
    expect((await phone.prompt(body.sessionId, "and again")).status).toBe(200);
  });

  it("ends the session on Deny, without choosing anything", async () => {
    const { body } = await phone.startSession();
    await phone.answer(await askOf(body.sessionId), { decision: "deny" });
    await waitUntil(async () => (await rig.ask({ type: "list" })).sessions?.length === 0, "the session to end");
    expect(typed()).toBe("");
  });

  it("goes away when it is answered in the terminal, and isn't asked twice", async () => {
    const { body } = await phone.startSession();
    await askOf(body.sessionId);
    await rig.ask({ type: "type", sessionId: body.sessionId, data: "\x1b[B" });
    await waitUntil(async () => (await pendingAsks()).length === 0, "the ask to close");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await pendingAsks()).toEqual([]);
    await rig.ask({ type: "type", sessionId: body.sessionId, data: "\r" });
    await waitUntil(() => trustNotes().length > 0, "the answer");
    expect(trustNotes()).toEqual(["yes"]);
  });

  it("moves to the computer when its tab opens there", async () => {
    const { body } = await phone.startSession();
    await askOf(body.sessionId);
    const tab = await HostConnection.open(rig.endpoint, TAB_PID);
    await tab.request({ type: "attach", sessionId: body.sessionId, ...TERMINAL_SIZE });
    await waitUntil(async () => (await pendingAsks()).length === 0, "the ask to close");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await pendingAsks()).toEqual([]);
    expect(typed()).toBe("");
    tab.close();
  });
  it("stays in the terminal when Claude warns about the folder", async () => {
    fs.writeFileSync(path.join(rig.project, ".untrusted"), " This folder has hooks");
    await phone.startSession();
    await waitUntil(() => rig.notes().some(({ args }) => args !== undefined), "Claude");
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await pendingAsks()).toEqual([]);
    expect(typed()).toBe("");
  });

  it("is not mistaken for a running chat that shows the same text", async () => {
    fs.rmSync(path.join(rig.project, ".untrusted"));
    const { body } = await phone.startSession();
    await waitUntil(async () => (await phone.get("/v1/sessions")).body.sessions[0]?.state === "idle", "the session");
    await waitUntil(() => rig.notes().some(({ args }) => args !== undefined), "Claude");
    const choices = "\u276f No, exit Yes, I trust this folder enter to confirm \u00b7 esc to cancel";
    const text = `Trust this folder? ${rig.project} Files here can run code without asking. ${choices}`;
    await rig.ask({ type: "type", sessionId: body.sessionId, data: text });
    await new Promise((resolve) => setTimeout(resolve, 800));
    const liveDir = path.join(rig.home, ".claude", "sessions");
    fs.readdirSync(liveDir).forEach((name) => fs.writeFileSync(path.join(liveDir, name), "{"));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await pendingAsks()).toEqual([]);
  });
});

describe("Codex's question whether to trust a folder", () => {
  let rig: PhoneRig;
  let phone: Phone;
  let live: LiveSocket;

  beforeEach(async () => {
    rig = await PhoneRig.start();
    await rig.publish({});
    fs.writeFileSync(path.join(rig.project, ".untrusted"), "");
    phone = await rig.pair();
    live = await phone.live();
  });

  afterEach(() => rig.stop());

  const trustNotes = () => rig.notes().flatMap(({ trust }) => trust ?? []);
  const typed = () => rig.notes().map((note) => note.typed ?? "").join("");
  const pendingAsks = async (): Promise<PhoneAsk[]> => (await phone.get("/v1/asks")).body.asks;

  async function startAndAsk(): Promise<PhoneAsk> {
    const { body } = await phone.startSession({ cli: "codex", prompt: "plan the week" });
    const isAsked = (ask: PhoneAsk) => ask.sessionId === body.sessionId;
    return (await live.sees("asks", (event) => event.asks.some(isAsked))).asks.find(isAsked);
  }

  it("reaches the phone in words that are true for Codex, and Allow starts its chat", async () => {
    const ask = await startAndAsk();
    expect(ask).toMatchObject({ kind: "permission", toolName: "Trust this folder", folder: rig.project, isCut: false, isFolderTrust: true });
    const { fields } = ask as { fields: { name: string; text: string }[] };
    expect(fields[0]).toEqual({ name: "Folder", text: rig.project });
    expect(fields[1].text).toContain("Codex can read, edit and run files");
    expect((await phone.prompt(ask.sessionId, "hello")).body.message).toBe("Codex is waiting for an answer. Answer it first.");
    expect((await phone.answer(ask, { decision: "allow" })).status).toBe(200);
    await waitUntil(() => trustNotes().length > 0, "the answer");
    expect(trustNotes()).toEqual(["yes"]);
    expect(typed()).toBe("\r");
    const hasOwnId = ({ sessions }: { sessions: PhoneSession[] }) => sessions.some(({ sessionId, launchId }) => launchId === ask.sessionId && sessionId !== launchId);
    await live.sees("sessions", hasOwnId);
    expect(await pendingAsks()).toEqual([]);
    expect(rig.logLines.join("\n")).not.toContain("Agent Command Center");
  });

  it("ends the session on Deny, without choosing anything", async () => {
    await phone.answer(await startAndAsk(), { decision: "deny" });
    await waitUntil(async () => (await rig.ask({ type: "list" })).sessions?.length === 0, "the session to end");
    expect(typed()).toBe("");
  });
});
