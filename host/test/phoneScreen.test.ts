import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../src/hostConnection";
import { PhoneSession, ShownScreen } from "../src/phoneProtocol";
import { screenAfter, readShownScreen, screenInputFrom } from "../src/phoneScreen";
import { Answer, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const PUSH_TOKEN = "fcm-token:APA91b-a_registration.token";
const QUICK_LIMITS = { screenStartLimitMs: 300, screenRestMs: 300, screenAskLimitMs: 300 };
// A question the host has no card for, because the words are not the ones it knows.
const UNKNOWN_QUESTION = "  This folder has hooks";
let rig: PhoneRig;
let phone: Phone;

beforeEach(async () => {
  rig = await PhoneRig.start(QUICK_LIMITS);
  await rig.publish({});
  phone = await rig.pair();
});

afterEach(() => rig.stop());

const pause = (waitMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, waitMs));
const typed = (): string => rig.notes().map((note) => note.typed ?? "").join("");
const screenOf = async (sessionId: string): Promise<ShownScreen> => (await phone.get(`/v1/sessions/${sessionId}/screen`)).body;
const input = (sessionId: string, body: object): Promise<Answer> => phone.post(`/v1/sessions/${sessionId}/screen/input`, { requestId: randomUUID(), ...body });
const isFlagged = (sessionId: string) => ({ sessions }: { sessions: PhoneSession[] }): boolean =>
  sessions.some((session) => [session.sessionId, session.launchId].includes(sessionId) && session.needsScreen === true);

async function screenWith(sessionId: string, text: string): Promise<ShownScreen> {
  let screen: ShownScreen = { screenId: "", text: "" };
  await waitUntil(async () => {
    await pause(100);
    screen = await screenOf(sessionId);
    return screen.text.includes(text);
  }, `"${text}" on the screen`);
  return screen;
}

async function startWithUnknownQuestion(): Promise<string> {
  fs.writeFileSync(path.join(rig.project, ".untrusted"), UNKNOWN_QUESTION);
  return (await phone.startSession({ cli: "codex", prompt: "plan the week" })).body.sessionId;
}

async function startAtPrompt(): Promise<string> {
  const { sessionId } = (await phone.startSession()).body;
  await screenWith(sessionId, "an earlier answer");
  return sessionId;
}

describe("a session's screen as text", () => {
  it("answers a question the host has no card for, and the chat starts", async () => {
    const live = await phone.live();
    const sessionId = await startWithUnknownQuestion();
    await live.sees("sessions", isFlagged(sessionId));
    const first = await screenWith(sessionId, "This folder has hooks");
    expect(first.text).toContain("\n\u203a 1. Trust and continue\n  2. Back to Agent Command Center\n\n  enter continue");
    expect(first.text).toBe(first.text.trimEnd());

    const requestId = randomUUID();
    const downs = await Promise.all([1, 2].map(() => input(sessionId, { requestId, screenId: first.screenId, key: "down" })));
    const second: ShownScreen = downs[0].body;
    expect(downs.map(({ status }) => status)).toEqual([200, 200]);
    expect(downs[1].body).toEqual(second);
    expect(second.text).toContain("\n  1. Trust and continue\n\u203a 2. Back to Agent Command Center");
    expect(await screenOf(sessionId)).toEqual(second);

    const stale = await input(sessionId, { screenId: first.screenId, key: "enter" });
    expect([stale.status, stale.body.error]).toEqual([409, "screenChanged"]);
    expect(typed()).toBe("\x1b[B");

    const third = (await input(sessionId, { screenId: second.screenId, key: "up" })).body;
    expect(third.screenId).toBe(first.screenId);
    expect((await phone.get("/v1/sessions")).body.sessions[0].needsScreen).toBe(true);
    expect((await input(sessionId, { screenId: third.screenId, key: "enter" })).status).toBe(200);
    await waitUntil(() => rig.notes().some(({ trust }) => trust === "yes"), "the answer");
    await waitUntil(async () => {
      await pause(100);
      const [session] = (await phone.get("/v1/sessions")).body.sessions;
      return session.sessionId !== sessionId && session.needsScreen === undefined;
    }, "the chat to start");
  }, 60_000);

  it("takes a line of text without Enter, and without key presses in it", async () => {
    const sessionId = await startAtPrompt();
    const { screenId } = await screenOf(sessionId);
    const answer = await input(sessionId, { screenId, text: "blue\x1b[A\x03 sky" });
    expect(answer.body.text).toContain("\u276f blue[A sky");
    expect(typed()).toBe("blue[A sky");
    expect(rig.notes().some(({ submitted }) => submitted !== undefined)).toBe(false);
    expect(rig.logLines.join("\n")).not.toMatch(/sky|earlier answer/);
  });

  it("refuses input while a card can answer, and says so for a prompt that finds no prompt box", async () => {
    const live = await phone.live();
    rig.writeTool("push", "Bash", { command: "git push" });
    const { sessionId } = (await phone.startSession({ prompt: "use-tool push" })).body;
    await live.sees("asks", ({ asks }) => asks.length === 1);
    const refused = await input(sessionId, { screenId: (await screenOf(sessionId)).screenId, key: "enter" });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "notAtPrompt", message: "Claude is waiting for an answer. Answer it first." });
    expect(typed()).toBe("");
    const other = (await phone.startSession({ prompt: "ask-permission" })).body.sessionId;
    expect((await phone.prompt(other, "hello")).body.message).toBe("The session isn't waiting for a prompt. Look at its screen to see what it asks.");
  }, 60_000);

  it("types nothing for a phone that was cut off while its input waited its turn", async () => {
    const { sessionId } = (await phone.startSession({ prompt: "ask-permission" })).body;
    await screenWith(sessionId, "Allow this command?");
    const other = await rig.pair("Tablet");
    const prompting = other.prompt(sessionId, "hello");
    await waitUntil(() => typed() !== "", "the prompt's probe");
    const { screenId } = await screenOf(sessionId);
    void input(sessionId, { screenId, key: "enter" }).catch(() => undefined);
    await pause(200);
    await rig.ask({ type: "revokePhone", phoneId: phone.phoneId });
    await prompting;
    await pause(500);
    expect(typed()).not.toContain("\r");
  }, 60_000);

  it("works only for hosted sessions that run", async () => {
    const [asleep, elsewhere] = [randomUUID(), randomUUID()];
    const saved = [{ sessionId: asleep, title: "Asleep", state: "suspended" as const }, { sessionId: elsewhere, title: "Elsewhere", state: "idle" as const }];
    await rig.publish({ groups: [{ title: "Work", sessionIds: [asleep, elsewhere] }], sessions: saved });
    expect((await phone.get(`/v1/sessions/${asleep}/screen`)).body.error).toBe("notRunning");
    expect((await phone.get(`/v1/sessions/${elsewhere}/screen`)).body.error).toBe("notHosted");
    expect((await input(elsewhere, { screenId: "x", key: "up" })).body.error).toBe("notHosted");
  });
});

describe("a session that needs its screen", () => {
  it("is never one that was started without a prompt", async () => {
    const live = await phone.live();
    const { sessionId } = (await phone.startSession({ cli: "codex" })).body;
    await screenWith(sessionId, "an earlier answer");
    await pause(1_500);
    expect(live.ofType("sessions").some(isFlagged(sessionId))).toBe(false);
  });

  it("is a Claude that asks in its terminal, until it no longer does", async () => {
    const live = await phone.live();
    const sessionId = await startAtPrompt();
    await phone.prompt(sessionId, "work 100 waiting");
    await live.sees("sessions", isFlagged(sessionId));
    await rig.ask({ type: "type", sessionId, data: "work 50 idle" });
    await rig.ask({ type: "type", sessionId, data: "\r" });
    await waitUntil(() => !isFlagged(sessionId)(live.ofType("sessions").at(-1)), "the flag to go");
  });

  it("is told to a phone that is away, once", async () => {
    rig.hasPushKey = true;
    await phone.post("/v1/notifications", { token: PUSH_TOKEN });
    const sessionId = await startWithUnknownQuestion();
    await waitUntil(() => rig.pushes.length > 0, "the notice");
    await pause(1_500);
    expect(rig.pushes.map(({ data }) => data)).toEqual([{ kind: "needsAnswer", phoneId: phone.phoneId, sessionId }]);
  });

  it("is told only after the user has left its tab", async () => {
    rig.hasPushKey = true;
    await phone.post("/v1/notifications", { token: PUSH_TOKEN });
    const sessionId = await startWithUnknownQuestion();
    const tabPid = 4242;
    const tab = await HostConnection.open(rig.endpoint, tabPid);
    await tab.request({ type: "attach", sessionId, cols: 120, rows: 30 });
    await rig.ask({ type: "frontTab", tabPid });
    await waitUntil(async () => {
      await pause(100);
      return isFlagged(sessionId)((await phone.get("/v1/sessions")).body);
    }, "the flag");
    await pause(1_000);
    expect(rig.pushes).toEqual([]);
    await rig.ask({ type: "frontTab", tabPid: null });
    await waitUntil(() => rig.pushes.length === 1, "the notice");
    tab.close();
  });
});

describe("a stalled terminal view", () => {
  it("leaves one line in the host log, and only for a stage the host knows", async () => {
    const stalled = await phone.post("/v1/terminal-stall", { stage: "size" });
    expect([stalled.status, stalled.body]).toEqual([200, {}]);
    expect((await phone.post("/v1/terminal-stall", { stage: "size\nfake line" })).body.error).toBe("badRequest");
    expect(rig.logLines.filter((line) => line.includes("stalled"))).toEqual(["the phone's terminal view stalled at: size"]);
  });
});

describe("screen input", () => {
  const screenId = "0a1b";

  it("is one known key or one line of text", () => {
    const keys = ["up", "down", "left", "right", "enter", "escape", "tab", "space"];
    const sequences = keys.map((key) => screenInputFrom({ screenId, key }).typed);
    expect(sequences).toEqual(["\x1b[A", "\x1b[B", "\x1b[D", "\x1b[C", "\r", "\x1b", "\t", " "]);
    expect(screenInputFrom({ screenId, text: "x".repeat(4_000), key: null }).typed).toHaveLength(4_000);
    const refused = [{}, { key: "up", text: "a" }, { key: "f1" }, { key: "constructor" }, { key: 1 }, { text: "" }, { text: "a\nb" }, { text: "a\r" }, { text: 7 }];
    [...refused, { text: "x".repeat(4_001) }].forEach((body) => expect(() => screenInputFrom({ screenId, ...body })).toThrow(expect.objectContaining({ code: "badRequest" })));
    expect(() => screenInputFrom({ key: "up" })).toThrow(expect.objectContaining({ code: "badRequest" }));
  });

  it("waits for the next screen to stand still, but not for ever", async () => {
    let text = "one  \n\n  two \n\n";
    const session = { screen: async () => ({ text, isPasteBracketed: false }) };
    const before = await readShownScreen(session);
    expect(before.text).toBe("one\n\n  two");
    setTimeout(() => (text = "half"), 100);
    setTimeout(() => (text = "whole"), 200);
    expect((await screenAfter(session, before.screenId)).text).toBe("whole");
    const startedAtMs = Date.now();
    await screenAfter(session, (await readShownScreen(session)).screenId);
    expect(Date.now() - startedAtMs).toBeLessThan(2_500);
  });
});
