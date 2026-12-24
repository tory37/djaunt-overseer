import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { CliNote, LiveSocket, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const PUSH_TOKEN = "fcm-token:APA91b-a_registration.token";
const OTHER_PUSH_TOKEN = `${PUSH_TOKEN}-2`;
const TAB_PID = 4242;
let rig: PhoneRig;
let phone: Phone;

beforeEach(async () => {
  rig = await PhoneRig.start();
  rig.hasPushKey = true;
  await rig.publish({});
  rig.writeTool("push", "Bash", { command: "git push origin main" });
  phone = await rig.pair();
});

afterEach(() => rig.stop());

const turnOn = (asker = phone, token: unknown = PUSH_TOKEN): ReturnType<Phone["post"]> => asker.post("/v1/notifications", { token });
const pushKinds = (): string[] => rig.pushes.map(({ data }) => data.kind);
const waitForPush = (kind: string): Promise<void> => waitUntil(() => pushKinds().includes(kind), `a ${kind} notice`);
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 2_000));

async function waitForNote(field: keyof CliNote): Promise<void> {
  await waitUntil(() => rig.notes().some((note) => note[field] !== undefined), `a note with ${field}`);
}

async function startAndAsk(): Promise<string> {
  return (await phone.startSession({ prompt: "use-tool push" })).body.sessionId;
}

async function leave(live: LiveSocket): Promise<void> {
  live.socket.close();
  await waitUntil(async () => (await rig.status()).phones?.every(({ isConnected }) => !isConnected) ?? false, "the phone to leave");
}

describe("a question while the app is closed", () => {
  it("waits for the phone, which is told once, and can be answered there", async () => {
    expect((await turnOn()).body).toEqual({ canNotify: true });
    const sessionId = await startAndAsk();
    await waitForPush("needsAnswer");
    expect(rig.pushes).toEqual([{ pushToken: PUSH_TOKEN, data: { kind: "needsAnswer", phoneId: phone.phoneId, sessionId }, lifetimeSeconds: 86_400 }]);
    await settle();
    const live = await phone.live();
    const { asks } = await live.sees("asks", (event) => event.asks.length === 1);
    expect((await phone.answer(asks[0], { decision: "allow" })).status).toBe(200);
    await waitForNote("decidedBy");
    expect(rig.notes().find(({ decidedBy }) => decidedBy !== undefined)).toMatchObject({ decidedBy: "hook", decision: { behavior: "allow" } });
    expect(pushKinds()).toEqual(["needsAnswer"]);
    expect(rig.logLines.filter((line) => line.includes("notification"))).toEqual(['notification "needsAnswer": sent']);
  });

  it("is told to a phone that leaves without an answer", async () => {
    await turnOn();
    const live = await phone.live();
    await startAndAsk();
    await live.sees("asks", ({ asks }) => asks.length === 1);
    expect(rig.pushes).toEqual([]);
    live.socket.terminate();
    await waitForPush("needsAnswer");
    expect((await phone.get("/v1/asks")).body.asks).toHaveLength(1);
  });

  it("is told once more while it stays open, and again only if that fails", async () => {
    await rig.stopHost();
    rig.askReminderMs = 1_500;
    await rig.startHost();
    await waitUntil(async () => (await phone.get("/v1/status").catch(() => undefined))?.status === 200, "the host");
    await turnOn();
    await startAndAsk();
    await waitForPush("needsAnswer");
    rig.pushResult = "failed";
    await waitUntil(() => rig.pushes.length === 2, "the reminder");
    rig.pushResult = "sent";
    await waitUntil(() => rig.pushes.length === 3, "the reminder again");
    await settle();
    expect(rig.pushes).toHaveLength(3);
    expect((await phone.get("/v1/asks")).body.asks).toHaveLength(1);
  });

  it("goes to the terminal when nobody can be told", async () => {
    await startAndAsk();
    await waitForNote("isQuestionShown");
    expect(rig.pushes).toEqual([]);
  });

  it("goes to the terminal once Firebase calls the phone gone", async () => {
    await turnOn();
    rig.pushResult = "phoneGone";
    await startAndAsk();
    await waitForNote("isQuestionShown");
    const saved = fs.readFileSync(path.join(rig.directory, "phones.json"), "utf8");
    expect(saved).not.toContain(PUSH_TOKEN);
  });
});

describe("a question that nobody can be told about", () => {
  it("goes to the terminal when Firebase fails", async () => {
    await turnOn();
    rig.pushResult = "failed";
    await startAndAsk();
    await waitForNote("isQuestionShown");
    expect(pushKinds()).toEqual(["needsAnswer"]);
  });

  it("goes to the terminal while Tailscale is off", async () => {
    await turnOn();
    const { body } = await phone.startSession();
    await settle();
    rig.setTailscale({ backendState: "Stopped" });
    await waitUntil(async () => (await rig.status()).phoneLink?.kind === "waiting", "the link to close");
    await rig.ask({ type: "type", sessionId: body.sessionId, data: "use-tool push\r" });
    await waitForNote("isQuestionShown");
    expect(rig.pushes).toEqual([]);
  });
});

describe("a finished turn", () => {
  it("is told once, after it stays finished", async () => {
    await turnOn();
    const { body } = await phone.startSession();
    await settle();
    await phone.prompt(body.sessionId, "work 1000");
    await waitForPush("finished");
    await settle();
    expect(rig.pushes).toEqual([{ pushToken: PUSH_TOKEN, data: { kind: "finished", phoneId: phone.phoneId, sessionId: body.sessionId }, lifetimeSeconds: 14400 }]);
  });

  it("is not told to someone who is looking", async () => {
    await turnOn();
    const { body } = await phone.startSession();
    const live = await phone.live();
    await phone.prompt(body.sessionId, "work 1000");
    await settle();
    await leave(live);
    await rig.ask({ type: "frontTab", tabPid: TAB_PID });
    await phone.prompt(body.sessionId, "work 1000");
    await settle();
    expect(rig.pushes).toEqual([]);
  });

  it("is not a turn that waits for an answer", async () => {
    await turnOn();
    const { body } = await phone.startSession();
    await settle();
    await phone.prompt(body.sessionId, "work 1000 waiting");
    await settle();
    expect(rig.pushes).toEqual([]);
  });
});

describe("the phone's side", () => {
  it("can send a test, and hears why it can't", async () => {
    expect((await phone.post("/v1/notifications/test")).body.error).toBe("cantNotify");
    await turnOn();
    expect((await phone.post("/v1/notifications/test")).status).toBe(200);
    expect(rig.pushes.map(({ data }) => data)).toEqual([{ kind: "test", phoneId: phone.phoneId }]);
    rig.pushResult = "failed";
    expect((await phone.post("/v1/notifications/test")).status).toBe(409);
    rig.hasPushKey = false;
    expect((await turnOn()).body).toEqual({ canNotify: false });
    expect((await phone.post("/v1/notifications/test")).body.message).toContain("no Firebase key");
  });

  it("turns them off, refuses odd tokens, and never lists a token", async () => {
    for (const token of [{}, 5, "", "short", `${PUSH_TOKEN}\n`, "x".repeat(5_000)]) {
      expect((await turnOn(phone, token)).status).toBe(400);
    }
    await turnOn();
    expect(JSON.stringify(await rig.status())).not.toContain(PUSH_TOKEN);
    await turnOn(phone, null);
    await startAndAsk();
    await waitForNote("isQuestionShown");
    expect(rig.pushes).toEqual([]);
  });

  it("is told once after pairing again, and not after it is revoked", async () => {
    await turnOn();
    const again = await rig.pair();
    await turnOn(again);
    const other = await rig.pair("Other");
    await turnOn(other, OTHER_PUSH_TOKEN);
    await rig.ask({ type: "revokePhone", phoneId: other.phoneId });
    await startAndAsk();
    await waitForPush("needsAnswer");
    expect(rig.pushes.map(({ data }) => data.phoneId)).toEqual([again.phoneId]);
  });
});
