import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../src/hostConnection";
import { PhoneAsk } from "../src/phoneProtocol";
import { CliNote, LiveSocket, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const COMMAND = "git push origin main";
const QUESTION = {
  question: "Which color?",
  header: "Color",
  options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold" }],
  multiSelect: false,
};
const TERMINAL_SIZE = { cols: 120, rows: 30 };
const TAB_PID = 4242;

let rig: PhoneRig;
let phone: Phone;
let live: LiveSocket;
const tabs: HostConnection[] = [];

beforeEach(async () => {
  rig = await PhoneRig.start();
  await rig.publish({});
  rig.writeTool("push", "Bash", { command: COMMAND, description: "Push the work" });
  rig.writeTool("shown", "Bash", { command: COMMAND }, true);
  rig.writeTool("question", "AskUserQuestion", { questions: [QUESTION] });
  phone = await rig.pair();
  live = await phone.live();
});

afterEach(async () => {
  tabs.splice(0).forEach((tab) => tab.close());
  await rig.stop();
});

async function claudeUses(tool: string): Promise<string> {
  const { body } = await phone.startSession({ prompt: `use-tool ${tool}` });
  return body.sessionId;
}

async function askFor(tool: string): Promise<PhoneAsk> {
  const sessionId = await claudeUses(tool);
  const { asks } = await live.sees("asks", (event) => event.asks.some((ask: PhoneAsk) => ask.sessionId === sessionId));
  return asks.find((ask: PhoneAsk) => ask.sessionId === sessionId);
}

async function noteWith(field: keyof CliNote): Promise<CliNote> {
  await waitUntil(() => rig.notes().some((note) => note[field] !== undefined), `a note with ${field}`);
  return rig.notes().find((note) => note[field] !== undefined) as CliNote;
}

async function expectTerminalQuestion(): Promise<void> {
  await noteWith("isQuestionShown");
  expect(rig.notes().filter(({ decidedBy }) => decidedBy !== undefined)).toEqual([]);
}

async function pendingAsks(asker = phone): Promise<PhoneAsk[]> {
  return (await asker.get("/v1/asks")).body.asks;
}

async function openTab(sessionId: string): Promise<HostConnection> {
  const tab = await HostConnection.open(rig.endpoint, TAB_PID);
  tabs.push(tab);
  await tab.request({ type: "attach", sessionId, ...TERMINAL_SIZE });
  return tab;
}

describe("a permission request", () => {
  it("shows the whole command and is allowed once", async () => {
    const ask = await askFor("push");
    expect(ask).toMatchObject({
      kind: "permission",
      toolName: "Bash",
      folder: rig.project,
      agentName: null,
      isCut: false,
      fields: [{ name: "command", text: COMMAND }, { name: "description", text: "Push the work" }],
    });
    await live.sees("sessions", ({ sessions }) => sessions.some(({ sessionId, needsAnswer }: any) => sessionId === ask.sessionId && needsAnswer === true));
    expect((await phone.answer(ask, { decision: "allow" })).status).toBe(200);
    expect(await noteWith("decidedBy")).toMatchObject({ decidedBy: "hook", decision: { behavior: "allow" } });
    expect(await live.sees("askClosed")).toMatchObject({ askId: ask.askId, sessionId: ask.sessionId, outcome: "allowed" });
    expect(await pendingAsks()).toEqual([]);
    const { sessions } = (await phone.get("/v1/sessions")).body;
    expect(sessions.every((session: object) => !("needsAnswer" in session))).toBe(true);
  });

  it("is denied with a message that can't press keys", async () => {
    const ask = await askFor("push");
    await phone.answer(ask, { decision: "deny", message: " Use a\x1b branch " });
    expect((await noteWith("decidedBy")).decision).toEqual({ behavior: "deny", message: "Use a branch" });
  });

  it("takes a repeated answer once, and refuses any later one", async () => {
    const ask = await askFor("push");
    const first = await phone.answer(ask, { decision: "deny" }, "retry-1");
    const repeated = await phone.answer(ask, { decision: "deny" }, "retry-1");
    const later = await phone.answer(ask, { decision: "allow" });
    expect([first.status, repeated.status, later.status, later.body.error]).toEqual([200, 200, 409, "askGone"]);
    expect((await noteWith("decidedBy")).decision.behavior).toBe("deny");
  });

  it("marks hostile text", async () => {
    rig.writeTool("hostile", "Bash", { command: "echo ok\u202e\u200b\rrm -rf ~" });
    const ask = await askFor("hostile");
    expect(ask).toMatchObject({ fields: [{ name: "command", text: "echo ok⟨U+202E⟩⟨U+200B⟩⟨U+000D⟩rm -rf ~" }] });
  });

  it("can be denied but not allowed when it is cut", async () => {
    rig.writeTool("huge", "Write", { content: "x".repeat(200_000) });
    const ask = await askFor("huge");
    expect(ask).toMatchObject({ isCut: true });
    const allowed = await phone.answer(ask, { decision: "allow" });
    expect([allowed.status, allowed.body.error]).toEqual([409, "askTooLong"]);
    expect(await pendingAsks()).toHaveLength(1);
    expect((await phone.answer(ask, { decision: "deny" })).status).toBe(200);
  });

  it("stops a prompt that is being typed when it opens", async () => {
    const { body } = await phone.startSession();
    const { askKey = "" } = await noteWith("askKey");
    const prompting = phone.prompt(body.sessionId, "hello");
    await noteWith("typed");
    const content = { kind: "permission" as const, toolName: "Bash", folder: ".", agentName: null, fields: [], isCut: false };
    const asking = rig.ask({ type: "askPhone", askKey, content });
    expect((await prompting).body.error).toBe("notAtPrompt");
    expect(rig.notes().some(({ submitted }) => submitted !== undefined)).toBe(false);
    await rig.ask({ type: "type", sessionId: body.sessionId, data: "x" });
    expect((await asking).decision).toBeUndefined();
  });

  // AskUserQuestion's typed answer field echoes text like a prompt box, and an Enter there answers the question.
  it("types nothing while Claude asks something only its terminal shows", async () => {
    const { body } = await phone.startSession();
    const { pid } = await noteWith("askKey");
    const liveFile = path.join(rig.home, ".claude", "sessions", `${pid}.json`);
    await waitUntil(() => fs.existsSync(liveFile), "the live file");
    const asking = { ...JSON.parse(fs.readFileSync(liveFile, "utf8")), status: "waiting", waitingFor: "input needed" };
    fs.writeFileSync(liveFile, JSON.stringify(asking));
    const prompted = await phone.prompt(body.sessionId, "hello");
    expect([prompted.status, prompted.body.error]).toEqual([409, "notAtPrompt"]);
    expect(prompted.body.message).toContain("terminal");
    expect((await phone.post(`/v1/sessions/${body.sessionId}/suspend`)).status).toBe(200);
    expect(rig.notes().some(({ typed }) => typed !== undefined)).toBe(false);
  });

  it("stops a phone's prompt, and lets the phone suspend the session", async () => {
    const ask = await askFor("push");
    const prompted = await phone.prompt(ask.sessionId, "hello");
    expect([prompted.status, prompted.body.error]).toEqual([409, "notAtPrompt"]);
    expect(rig.notes().some(({ typed }) => typed !== undefined)).toBe(false);
    expect((await phone.post(`/v1/sessions/${ask.sessionId}/suspend`)).status).toBe(200);
    expect(await live.sees("askClosed")).toMatchObject({ outcome: "withdrawn" });
    expect(rig.notes().some(({ decidedBy }) => decidedBy === "hook")).toBe(false);
    expect(rig.logLines).toContain(`session ${ask.sessionId}: a permission request was held for the phones`);
    expect(rig.logLines).toContain(`session ${ask.sessionId}: the permission request closed: withdrawn`);
  });
});

describe("a question", () => {
  it("is answered with an option", async () => {
    const ask = await askFor("question");
    expect(ask).toMatchObject({ kind: "question", questions: [{ header: "Color", question: "Which color?", options: QUESTION.options, isMultiSelect: false }] });
    expect((await phone.answer(ask, { decision: "answer", answers: [{ selected: [1] }] })).status).toBe(200);
    expect((await noteWith("decidedBy")).decision).toEqual({
      behavior: "allow",
      updatedInput: { questions: [QUESTION], answers: { "Which color?": "Blue" } },
    });
    expect(await live.sees("askClosed")).toMatchObject({ outcome: "answered" });
  });

  it("is answered with free text", async () => {
    const ask = await askFor("question");
    await phone.answer(ask, { decision: "answer", answers: [{ text: "Green" }] });
    expect((await noteWith("decidedBy")).decision.updatedInput.answers).toEqual({ "Which color?": "Green" });
  });

  it("stays open after an answer that doesn't fit", async () => {
    const ask = await askFor("question");
    const misfits = [
      {},
      { decision: "allow" },
      { decision: "always" },
      { decision: "answer" },
      { decision: "answer", answers: [] },
      { decision: "answer", answers: [null] },
      { decision: "answer", answers: [{ selected: [0, 1] }] },
      { decision: "answer", answers: [{ selected: [9] }] },
      { decision: "answer", answers: [{ selected: ["0"] }] },
      { decision: "answer", answers: [{ selected: [], text: "x".repeat(5_000) }] },
      { decision: "deny", message: 7 },
    ];
    for (const body of misfits) {
      expect((await phone.answer(ask, body)).status).toBe(400);
    }
    expect(await pendingAsks()).toHaveLength(1);
  });
});

describe("the first answer wins", () => {
  it("between two phones", async () => {
    const otherPhone = await rig.pair("Other");
    const otherLive = await otherPhone.live();
    const ask = await askFor("push");
    const answers = await Promise.all([phone.answer(ask, { decision: "allow" }), otherPhone.answer(ask, { decision: "deny" })]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const [outcome, behavior] = answers[0].status === 200 ? ["allowed", "allow"] : ["denied", "deny"];
    expect(await live.sees("askClosed")).toMatchObject({ outcome });
    expect(await otherLive.sees("askClosed")).toMatchObject({ outcome });
    expect((await noteWith("decidedBy")).decision.behavior).toBe(behavior);
  });

  it("when the computer answers a question Claude shows beside the hook", async () => {
    const ask = await askFor("shown");
    rig.host.sessionOf(ask.sessionId).type("2");
    expect(await live.sees("askClosed")).toMatchObject({ outcome: "withdrawn" });
    expect((await phone.answer(ask, { decision: "allow" })).body.error).toBe("askGone");
    expect(await noteWith("decidedBy")).toMatchObject({ decidedBy: "terminal", decision: "deny" });
  });

  it("when both answer at the same moment", async () => {
    const ask = await askFor("shown");
    const answering = phone.answer(ask, { decision: "allow" });
    rig.host.sessionOf(ask.sessionId).type("2");
    await answering;
    await noteWith("decidedBy");
    await live.sees("askClosed");
    expect(rig.notes().filter(({ decidedBy }) => decidedBy !== undefined)).toHaveLength(1);
    expect(await pendingAsks()).toEqual([]);
  });
});

describe("someone at the computer", () => {
  it("gets the question at once in a tab that is in front", async () => {
    const { body } = await phone.startSession();
    await openTab(body.sessionId);
    await rig.ask({ type: "frontTab", tabPid: TAB_PID });
    await phone.prompt(body.sessionId, "use-tool push");
    await expectTerminalQuestion();
    expect(live.ofType("askClosed")).toEqual([]);
    await rig.ask({ type: "frontTab", tabPid: null });
    rig.host.sessionOf(body.sessionId).type("2");
    await noteWith("decidedBy");
    await phone.prompt(body.sessionId, "use-tool push");
    await live.sees("asks", ({ asks }) => asks.length === 1);
  });

  it("gets a waiting question by bringing its tab to the front", async () => {
    const { body } = await phone.startSession();
    await openTab(body.sessionId);
    await phone.prompt(body.sessionId, "use-tool push");
    await live.sees("asks", ({ asks }) => asks.length === 1);
    await rig.ask({ type: "frontTab", tabPid: 1 });
    expect(await pendingAsks()).toHaveLength(1);
    await rig.ask({ type: "frontTab", tabPid: TAB_PID });
    expect(await live.sees("askClosed")).toMatchObject({ outcome: "movedToTerminal" });
    await expectTerminalQuestion();
  });

  it("gets it by opening the terminal or typing in it", async () => {
    const opened = await askFor("push");
    const tab = await openTab(opened.sessionId);
    await live.sees("askClosed", ({ askId, outcome }) => askId === opened.askId && outcome === "movedToTerminal");
    await noteWith("isQuestionShown");
    tab.send({ type: "input", data: "2" });
    await noteWith("decidedBy");
    await phone.prompt(opened.sessionId, "use-tool push");
    await waitUntil(async () => (await pendingAsks()).length === 1, "a second request");
    const [waiting] = await pendingAsks();
    const focusReport = "\x1b[I";
    tab.send({ type: "input", data: focusReport });
    await tab.request({ type: "list" });
    expect(await pendingAsks()).toHaveLength(1);
    tab.send({ type: "input", data: "x" });
    await live.sees("askClosed", ({ askId, outcome }) => askId === waiting.askId && outcome === "movedToTerminal");
  });

  it("waits no longer than the limit", async () => {
    await rig.stopHost();
    rig.askHoldLimitMs = 500;
    await rig.startHost();
    await waitUntil(async () => (await phone.get("/v1/status").catch(() => undefined))?.status === 200, "the host");
    live = await phone.live();
    await askFor("push");
    expect(await live.sees("askClosed")).toMatchObject({ outcome: "expired" });
    await expectTerminalQuestion();
  });

  it("waits for no phone that isn't there", async () => {
    live.socket.close();
    await waitUntil(async () => (await rig.status()).phones?.every(({ isConnected }) => !isConnected) ?? false, "the phone to leave");
    await claudeUses("push");
    await expectTerminalQuestion();
  });

  it("gets the question soon after the last phone leaves", async () => {
    await askFor("push");
    live.socket.terminate();
    await expectTerminalQuestion();
  });
});

describe("cutting a phone off never answers", () => {
  it("when the phone is revoked", async () => {
    const otherPhone = await rig.pair("Other");
    const otherLive = await otherPhone.live();
    const ask = await askFor("push");
    await rig.ask({ type: "revokePhone", phoneId: phone.phoneId });
    expect((await phone.answer(ask, { decision: "allow" })).status).toBe(401);
    expect(await pendingAsks(otherPhone)).toHaveLength(1);
    await rig.ask({ type: "revokePhone", phoneId: otherPhone.phoneId });
    await expectTerminalQuestion();
    expect(otherLive.ofType("askClosed").every(({ outcome }) => outcome === "movedToTerminal")).toBe(true);
  });

  it("when Overseer Mobile turns off", async () => {
    await askFor("push");
    await rig.ask({ type: "drain" });
    await expectTerminalQuestion();
    expect(await noteWith("hookExit")).toMatchObject({ hookExit: 0, hookOutput: "" });
    const { askKey = "" } = await noteWith("askKey");
    const content = { kind: "permission" as const, toolName: "Bash", folder: ".", agentName: null, fields: [], isCut: false };
    expect((await rig.ask({ type: "askPhone", askKey, content })).decision).toBeUndefined();
  });
});

describe("a request that isn't the asker's", () => {
  it("is refused under another session, an unknown id or no token", async () => {
    const first = await askFor("push");
    const second = await askFor("push");
    expect(first.askId).not.toBe(second.askId);
    const underOtherSession = await phone.answer({ sessionId: second.sessionId, askId: first.askId }, { decision: "allow" });
    const unknown = await phone.answer({ sessionId: first.sessionId, askId: "unknown" }, { decision: "allow" });
    expect([underOtherSession, unknown].map(({ status, body }) => [status, body.error])).toEqual([[409, "askGone"], [409, "askGone"]]);
    expect((await new Phone(rig, "wrong").answer(first, { decision: "allow" })).status).toBe(401);
    expect((await phone.answer(first, { decision: "allow", requestId: undefined })).status).toBe(400);
    expect(await pendingAsks()).toHaveLength(2);
  });

  it("is never shown for a hook whose key the host doesn't know", async () => {
    const { askId: _id, sessionId: _session, askedAtMs: _askedAt, ...content } = await askFor("push");
    const { askKey } = await noteWith("askKey");
    const reply = await rig.ask({ type: "askPhone", askKey: `${askKey}x`, content });
    expect(reply.decision).toBeUndefined();
    expect(await pendingAsks()).toHaveLength(1);
  });

  it("keeps commands, answers and keys out of the log", async () => {
    const ask = await askFor("push");
    await phone.answer(ask, { decision: "deny", message: "private words" });
    const { askKey = "" } = await noteWith("askKey");
    const log = rig.logLines.join("\n");
    [COMMAND, "private words", askKey].forEach((secret) => expect(log).not.toContain(secret));
  });
});
