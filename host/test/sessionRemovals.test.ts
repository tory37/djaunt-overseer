import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { windowsPrograms } from "../src/outsidePrograms";
import { PhoneSession } from "../src/phoneProtocol";
import { SessionState } from "../src/protocol";
import { Answer, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const TEST_LIMIT_MS = 90_000;
let rig: PhoneRig;
let phone: Phone;

async function publish(sessionIds: string[], state: SessionState, cli = "claude"): Promise<void> {
  const sessions = sessionIds.map((sessionId) => ({ sessionId, title: "Fix the build", state, cli, folder: rig.project }));
  await rig.publish({ groups: [{ title: "Work", sessionIds }], sessions });
}

function remove(sessionId: string): Promise<Answer> {
  return phone.post(`/v1/sessions/${sessionId}/remove`, {});
}

async function listedIds(): Promise<string[]> {
  return (await phone.get("/v1/sessions")).body.sessions.map((session: PhoneSession) => session.sessionId);
}

async function removedIds(): Promise<string[] | undefined> {
  return (await rig.ask({ type: "list" })).removedSessionIds;
}

async function startHosted(): Promise<string> {
  return (await phone.post("/v1/sessions", { requestId: randomUUID(), folder: rig.project, cli: "claude" })).body.sessionId;
}

beforeEach(async () => {
  rig = await PhoneRig.start();
  phone = await rig.pair();
  await rig.publish({});
});

afterEach(() => rig.stop());

describe("removing a session from a phone", () => {
  it("ends a hosted session, and hides it until the sidebar removed it too", async () => {
    const sessionId = await startHosted();
    await publish([sessionId, "other"], "idle");
    expect((await remove(sessionId)).body).toEqual({});
    expect((await rig.ask({ type: "list" })).sessions).toEqual([]);
    expect(await listedIds()).toEqual(["other"]);
    expect(await removedIds()).toEqual([sessionId]);
    await publish([sessionId, "other"], "idle");
    expect(await listedIds()).toEqual(["other"]);
    await rig.ask({ type: "forgetRemoved", sessionIds: [sessionId] });
    expect(await removedIds()).toEqual([]);
    expect(await listedIds()).toEqual(["other"]);
    expect((await remove(sessionId)).status).toBe(404);
  }, TEST_LIMIT_MS);

  it("only hides a suspended session, also after the host starts again", async () => {
    await publish(["asleep"], "suspended");
    expect((await remove("asleep")).status).toBe(200);
    await rig.stopHost();
    await rig.startHost();
    expect(await removedIds()).toEqual(["asleep"]);
    await waitUntil(async () => (await listedIds().catch(() => undefined))?.length === 0, "the list without it");
  }, TEST_LIMIT_MS);

  it("keeps the row of a session that was opened again before the sidebar removed it", async () => {
    const sessionId = randomUUID();
    await publish([sessionId], "suspended");
    await remove(sessionId);
    const program = { file: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], env: {} };
    await rig.ask({ type: "start", launch: { sessionId, name: "Again", cwd: rig.project, cols: 80, rows: 24, ...program } });
    expect(await removedIds()).toEqual([]);
    expect(await listedIds()).toEqual([sessionId]);
  }, TEST_LIMIT_MS);
  it("shows a session again that was opened again outside the host, without VS Code", async () => {
    const sessionId = randomUUID();
    await publish([sessionId], "suspended");
    await remove(sessionId);
    expect(await listedIds()).toEqual([]);
    await rig.startOutside({ sessionId });
    await waitUntil(async () => (await listedIds()).includes(sessionId), "the session on the list");
    expect(await removedIds()).toEqual([]);
  }, TEST_LIMIT_MS);

  it("stays removed when a take over began at the same time", async () => {
    const claude = await rig.startOutside();
    claude.type("hello\r");
    const projectFolder = rig.project.replace(/[^a-zA-Z0-9]/g, "-");
    const transcript = path.join(rig.home, ".claude", "projects", projectFolder, `${claude.sessionId}.jsonl`);
    await waitUntil(() => fs.existsSync(transcript), "the first answer");
    await publish([claude.sessionId], "idle");
    const takeOver = phone.post(`/v1/sessions/${claude.sessionId}/take-over`, { requestId: randomUUID(), when: "idle" });
    const [taken, removed] = await Promise.all([takeOver, remove(claude.sessionId)]);
    expect([200, 404, 409]).toContain(taken.status);
    expect(removed.status).toBe(200);
    expect(claude.hasEnded()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect((await rig.ask({ type: "list" })).sessions).toEqual([]);
    expect(await listedIds()).toEqual([]);
  }, TEST_LIMIT_MS);

  it("is removed even when that can't be saved", async () => {
    await publish(["asleep"], "suspended");
    fs.mkdirSync(path.join(rig.directory, "removed-sessions.json.tmp"));
    expect((await remove("asleep")).status).toBe(200);
    expect(await listedIds()).toEqual([]);
    expect(await removedIds()).toEqual(["asleep"]);
  }, TEST_LIMIT_MS);

  it("ends a busy Claude outside the host, and says so in its terminal", async () => {
    const claude = await rig.startOutside();
    claude.type("stay busy\r");
    await publish([claude.sessionId], "idle");
    expect((await remove(claude.sessionId)).body).toEqual({});
    expect(claude.hasEnded()).toBe(true);
    await waitUntil(() => claude.output().includes("[Overseer] This session was ended"), "the notice in its terminal");
    expect(await listedIds()).toEqual([]);
  }, TEST_LIMIT_MS);

  it("changes nothing when the program can't be proven", async () => {
    const claude = await rig.startOutside();
    await publish([claude.sessionId], "idle");
    rig.programs = { ...windowsPrograms, inspect: async () => ({ kind: "refused", reason: "denied" }) };
    expect(await remove(claude.sessionId)).toMatchObject({ status: 409, body: { error: "cantEnd" } });
    expect(claude.hasEnded()).toBe(false);
    expect(await listedIds()).toEqual([claude.sessionId]);
    expect(await removedIds()).toEqual([]);
  }, TEST_LIMIT_MS);

  it("refuses a GPT session that runs outside the host", async () => {
    await publish(["gpt"], "working", "codex");
    expect(await remove("gpt")).toMatchObject({ status: 409, body: { error: "cantEnd" } });
    expect(await listedIds()).toEqual(["gpt"]);
  }, TEST_LIMIT_MS);
});
