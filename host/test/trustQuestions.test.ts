import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostConnection } from "../src/hostConnection";
import { PhoneAsk } from "../src/phoneProtocol";
import { trustChoiceOn } from "../src/trustQuestions";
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
