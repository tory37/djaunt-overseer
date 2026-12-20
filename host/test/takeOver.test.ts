import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EndOutcome, ProgramIdentity, windowsPrograms } from "../src/outsidePrograms";
import { PhoneSession } from "../src/phoneProtocol";
import { SessionState, TakeOverNotice } from "../src/protocol";
import { Answer, OutsideClaude, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const TEST_LIMIT_MS = 90_000;
const SEVERAL_CHECKS_MS = 600;
let rig: PhoneRig;
let phone: Phone;

async function publishIdle(sessionIds: string[], state: SessionState = "idle", cli = "claude"): Promise<void> {
  const sessions = sessionIds.map((sessionId) => ({ sessionId, title: "Fix the build", state, status: "Blocked", cli, folder: rig.project }));
  await rig.publish({ groups: [{ title: "Work", sessionIds }], sessions });
}

async function outsideSession(options: Parameters<PhoneRig["startOutside"]>[0] = {}): Promise<OutsideClaude> {
  const claude = await rig.startOutside(options);
  claude.type("hello\r");
  await waitUntil(() => fs.existsSync(transcriptFile(claude.sessionId)), "the first answer");
  await publishIdle([claude.sessionId]);
  return claude;
}

function transcriptFile(sessionId: string): string {
  return path.join(rig.home, ".claude", "projects", rig.project.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}

function check(sessionId: string): Promise<Answer> {
  return phone.get(`/v1/sessions/${sessionId}/take-over`);
}

function takeOver(sessionId: string, when: string, from = phone, requestId: string = randomUUID()): Promise<Answer> {
  return from.post(`/v1/sessions/${sessionId}/take-over`, { requestId, when });
}

function cancel(sessionId: string): Promise<Answer> {
  return phone.post(`/v1/sessions/${sessionId}/take-over/cancel`, { requestId: randomUUID() });
}

async function onPhone(sessionId: string): Promise<PhoneSession> {
  return (await phone.get("/v1/sessions")).body.sessions.find((session: PhoneSession) => session.sessionId === sessionId);
}

async function noticeOf(sessionId: string): Promise<TakeOverNotice | undefined> {
  return (await rig.ask({ type: "list" })).takeOvers?.find((notice) => notice.sessionId === sessionId);
}

async function stageIs(sessionId: string, stage: string | undefined): Promise<void> {
  await waitUntil(async () => (await noticeOf(sessionId))?.stage === stage, `the stage ${stage}`);
}

async function severalChecks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SEVERAL_CHECKS_MS));
}

function resumeNotes(): ReturnType<PhoneRig["notes"]> {
  return rig.notes().filter(({ args }) => args?.includes("--resume"));
}

function expectOneWriter(): void {
  expect(rig.notes().flatMap(({ otherWriters = [] }) => otherWriters)).toEqual([]);
}

beforeEach(async () => {
  rig = await PhoneRig.start();
  phone = await rig.pair();
  await rig.publish({});
});

afterEach(() => rig.stop());

describe("taking over now", () => {
  it("ends an idle Claude by its own exit and resumes the same chat in the host", async () => {
    const claude = await outsideSession({ args: ["--disallowedTools", "Bash(git push:*)", "--verbose"] });
    expect((await check(claude.sessionId)).body).toEqual({
      canTakeOver: true,
      reason: null,
      activity: "idle",
      backgroundWork: { subagents: 0, shells: 0, monitors: 0, wakeups: 0 },
    });
    claude.type("a draft");
    expect((await takeOver(claude.sessionId, "now")).body).toEqual({});
    await stageIs(claude.sessionId, "done");
    expect(claude.hasEnded()).toBe(true);
    await waitUntil(() => claude.output().includes("[Overseer] Your phone took this session over"), "the notice in the old terminal");
    expect(rig.notes().find(({ pid, hasExited }) => pid === claude.pid && hasExited)).toBeDefined();
    const [resumed, ...others] = resumeNotes();
    expect(others).toEqual([]);
    expect(resumed.args?.slice(2)).toEqual(["--resume", claude.sessionId, "--disallowedTools", "Bash(git push:*)", "--verbose"]);
    expectOneWriter();
    const session = await onPhone(claude.sessionId);
    expect(session).toMatchObject({ title: "Fix the build", group: "Work", status: "Blocked", folder: rig.project, isHosted: true });
    expect(session.takeOver).toBeUndefined();
    expect((await noticeOf(claude.sessionId))?.launchPids).toContain(claude.pid);
    expect((await phone.prompt(claude.sessionId, "still there?")).status).toBe(200);
    const texts = (await phone.get(`/v1/sessions/${claude.sessionId}/messages`)).body.messages.map(({ text }: { text: string }) => text);
    expect(texts.slice(0, 2)).toEqual(["hello", "Answer to hello"]);
    expect(texts).not.toContain("a draft");
  }, TEST_LIMIT_MS);

  it("stops a busy turn, and says that it is busy", async () => {
    const claude = await outsideSession();
    claude.type("stay busy\r");
    await waitUntil(async () => (await check(claude.sessionId)).body.activity === "busy", "the turn");
    await takeOver(claude.sessionId, "now");
    await stageIs(claude.sessionId, "done");
    expect(rig.notes().some(({ pid, isStopped }) => pid === claude.pid && isStopped)).toBe(true);
    expectOneWriter();
  }, TEST_LIMIT_MS);

  it("ends a Claude that ignores it, by force, before anything resumes", async () => {
    const claude = await outsideSession({ isStubborn: true });
    await takeOver(claude.sessionId, "now");
    await stageIs(claude.sessionId, "done");
    expect(claude.hasEnded()).toBe(true);
    expect(rig.notes().some(({ pid, hasExited }) => pid === claude.pid && hasExited)).toBe(false);
    expectOneWriter();
  }, TEST_LIMIT_MS);

  it("works without VS Code, for two phones and the computer at once, and resumes once", async () => {
    const claude = await outsideSession();
    const otherPhone = await rig.pair("Tablet");
    const requestId = randomUUID();
    const answers = await Promise.all([
      takeOver(claude.sessionId, "now", phone, requestId),
      takeOver(claude.sessionId, "now", phone, requestId),
      takeOver(claude.sessionId, "now", otherPhone),
      rig.ask({ type: "cancelTakeOver", sessionId: claude.sessionId }),
    ]);
    expect(answers.slice(0, 3).map((answer) => (answer as Answer).status)).toEqual([200, 200, 200]);
    await stageIs(claude.sessionId, "done");
    expect(resumeNotes()).toHaveLength(1);
    expectOneWriter();
  }, TEST_LIMIT_MS);
});

describe("taking over when it finishes", () => {
  it("waits for the turn and for background work, shows the wait, and outlives the phone's connection", async () => {
    const claude = await outsideSession();
    claude.type("stay busy\r");
    await waitUntil(async () => (await check(claude.sessionId)).body.activity === "busy", "the turn");
    const socket = await phone.live();
    await takeOver(claude.sessionId, "idle");
    const isWaiting = ({ sessions }: { sessions: PhoneSession[] }): boolean => sessions[0]?.takeOver?.stage === "waiting";
    expect((await socket.sees("sessions", isWaiting)).sessions[0].takeOver.endsAtMs).toBeGreaterThan(Date.now());
    socket.socket.terminate();
    await severalChecks();
    expect(claude.hasEnded()).toBe(false);
    claude.type("\x1b");
    claude.type("/background\r");
    await severalChecks();
    expect(claude.hasEnded()).toBe(false);
    expect((await check(claude.sessionId)).body).toMatchObject({ activity: "background", backgroundWork: { shells: 1 } });
    claude.type("done\r");
    await stageIs(claude.sessionId, "done");
    expectOneWriter();
  }, TEST_LIMIT_MS);

  it.each(["the phone", "the computer"])("is cancelled from %s, and changes nothing", async (place) => {
    const claude = await outsideSession();
    claude.type("stay busy\r");
    await waitUntil(async () => (await check(claude.sessionId)).body.activity === "busy", "the turn");
    await takeOver(claude.sessionId, "idle");
    await stageIs(claude.sessionId, "waiting");
    if (place === "the phone") {
      expect((await cancel(claude.sessionId)).body).toEqual({});
      expect(await noticeOf(claude.sessionId)).toBeUndefined();
    } else {
      await rig.ask({ type: "cancelTakeOver", sessionId: claude.sessionId });
      expect((await onPhone(claude.sessionId)).takeOver).toEqual({ stage: "failed", message: "The wait was cancelled on the computer. Nothing was changed." });
    }
    claude.type("\x1b");
    await severalChecks();
    expect(claude.hasEnded()).toBe(false);
    expect(resumeNotes()).toEqual([]);
  }, TEST_LIMIT_MS);

  it("ends with its time limit", async () => {
    const claude = await outsideSession();
    claude.type("stay busy\r");
    await waitUntil(async () => (await check(claude.sessionId)).body.activity === "busy", "the turn");
    await takeOver(claude.sessionId, "idle");
    rig.clockOffsetMs = 2 * rig.takeOverWaitLimitMs;
    await stageIs(claude.sessionId, "failed");
    expect((await noticeOf(claude.sessionId))?.message).toContain("Nothing was changed");
    expect(claude.hasEnded()).toBe(false);
  }, TEST_LIMIT_MS);

  it("ends when its phone is revoked, but not while another phone waits too", async () => {
    const claude = await outsideSession();
    const otherPhone = await rig.pair("Tablet");
    claude.type("stay busy\r");
    await waitUntil(async () => (await check(claude.sessionId)).body.activity === "busy", "the turn");
    await Promise.all([takeOver(claude.sessionId, "idle"), takeOver(claude.sessionId, "idle", otherPhone)]);
    await rig.ask({ type: "revokePhone", phoneId: otherPhone.phoneId });
    await severalChecks();
    expect((await noticeOf(claude.sessionId))?.stage).toBe("waiting");
    await rig.ask({ type: "revokePhone", phoneId: phone.phoneId });
    await stageIs(claude.sessionId, undefined);
    claude.type("\x1b");
    await severalChecks();
    expect(claude.hasEnded()).toBe(false);
  }, TEST_LIMIT_MS);

  it("ends when Overseer Mobile is turned off", async () => {
    const claude = await outsideSession();
    claude.type("stay busy\r");
    await waitUntil(async () => (await check(claude.sessionId)).body.activity === "busy", "the turn");
    await takeOver(claude.sessionId, "idle");
    await rig.phones.close();
    expect(rig.phones.takeOvers()).toEqual([]);
    claude.type("\x1b");
    await severalChecks();
    expect(claude.hasEnded()).toBe(false);
  }, TEST_LIMIT_MS);

  it("goes back to waiting when Claude starts to work at the last moment", async () => {
    const claude = await outsideSession();
    let tries = 0;
    rig.programs = {
      inspect: windowsPrograms.inspect,
      end: (identity, options) => {
        tries += 1;
        return tries === 1 ? Promise.resolve({ kind: "refused", reason: "notIdle" }) : windowsPrograms.end(identity, options);
      },
    };
    await takeOver(claude.sessionId, "idle");
    await stageIs(claude.sessionId, "done");
    expect(tries).toBe(2);
  }, TEST_LIMIT_MS);
});

describe("a take over that can't be proven", () => {
  async function expectRefusal(claude: OutsideClaude, reason: RegExp): Promise<void> {
    const { body } = await check(claude.sessionId);
    expect(body).toMatchObject({ canTakeOver: false, activity: "unknown", backgroundWork: null });
    expect(body.reason).toMatch(reason);
    expect((await takeOver(claude.sessionId, "now")).body).toEqual({ error: "cantTakeOver", message: body.reason });
    expect(claude.hasEnded()).toBe(false);
    expect(resumeNotes()).toEqual([]);
  }

  function changeLiveFile(claude: OutsideClaude, changes: object): void {
    const file = path.join(rig.home, ".claude", "sessions", `${claude.pid}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...changes }));
  }

  it("is refused for a process id that another program has now", async () => {
    const claude = await outsideSession();
    changeLiveFile(claude, { procStart: "134000000000000000" });
    await expectRefusal(claude, /Another program/);
    changeLiveFile(claude, { procStart: undefined });
    await expectRefusal(claude, /doesn't record its process/);
  }, TEST_LIMIT_MS);

  it("is refused for a session that isn't in a terminal, or is open twice", async () => {
    const claude = await outsideSession();
    changeLiveFile(claude, { entrypoint: "sdk-ts" });
    await expectRefusal(claude, /doesn't run in a terminal/);
    changeLiveFile(claude, { entrypoint: "cli" });
    const copy = path.join(rig.home, ".claude", "sessions", `${process.pid}.json`);
    fs.writeFileSync(copy, JSON.stringify({ pid: process.pid, sessionId: claude.sessionId, status: "idle" }));
    await expectRefusal(claude, /open in two programs/);
  }, TEST_LIMIT_MS);

  it("is refused for an option that Overseer doesn't know", async () => {
    await expectRefusal(await outsideSession({ args: ["--new-limit"] }), /an option that Overseer can't pass on/);
  }, TEST_LIMIT_MS);

  it("is refused for a process that isn't Claude, which is left alone", async () => {
    const claude = await outsideSession();
    rig.programs = {
      ...windowsPrograms,
      inspect: async () => ({ kind: "facts", facts: { programPath: "C:\\Windows\\notepad.exe", commandLine: ["notepad.exe"], launchPids: [claude.pid] } }),
    };
    await expectRefusal(claude, /isn't Claude/);
  }, TEST_LIMIT_MS);

  it.each(["codex", "agy"])("is refused for %s, whose files name no process", async (cli) => {
    const sessionId = randomUUID();
    await publishIdle([sessionId], "idle", cli);
    const { body } = await check(sessionId);
    expect(body.canTakeOver).toBe(false);
    expect((await takeOver(sessionId, "now")).body.error).toBe("cantTakeOver");
  });

  it("ends nothing when the chat changes between the check and the end", async () => {
    const claude = await outsideSession();
    const { pid, sessionId } = claude;
    const { procStart } = JSON.parse(fs.readFileSync(path.join(rig.home, ".claude", "sessions", `${pid}.json`), "utf8"));
    const identity: ProgramIdentity = { pid, sessionId, processStart: procStart, liveFile: path.join(rig.home, ".claude", "sessions", `${pid}.json`) };
    const refused = (reason: string): EndOutcome => ({ kind: "refused", reason }) as EndOutcome;
    expect(await windowsPrograms.end({ ...identity, sessionId: randomUUID() }, { mustBeIdle: false, notice: "" })).toEqual(refused("otherChat"));
    expect(await windowsPrograms.end({ ...identity, processStart: "1" }, { mustBeIdle: false, notice: "" })).toEqual(refused("otherProcess"));
    changeLiveFile(claude, { status: "busy" });
    expect(await windowsPrograms.end(identity, { mustBeIdle: true, notice: "" })).toEqual(refused("notIdle"));
    expect(claude.hasEnded()).toBe(false);
  }, TEST_LIMIT_MS);

  it("needs a known time, a request id and a paired phone", async () => {
    const sessionId = randomUUID();
    await publishIdle([sessionId], "suspended");
    expect((await takeOver(sessionId, "later")).body.error).toBe("badRequest");
    expect((await phone.post(`/v1/sessions/${sessionId}/take-over`, { when: "now" })).body.error).toBe("badRequest");
    expect((await phone.post(`/v1/sessions/${sessionId}/take-over/cancel`)).body.error).toBe("badRequest");
    expect((await takeOver(sessionId, "now")).body.error).toBe("notRunning");
    expect((await check(randomUUID())).status).toBe(404);
    expect((await takeOver(sessionId, "now", new Phone(rig, "wrong.token"))).status).toBe(401);
  });
});

describe("a take over that goes wrong", () => {
  it("starts nothing while the old program still runs", async () => {
    const claude = await outsideSession();
    rig.programs = { ...windowsPrograms, end: async () => ({ kind: "refused", reason: "stillRunning" }) };
    await takeOver(claude.sessionId, "now");
    await stageIs(claude.sessionId, "failed");
    expect((await onPhone(claude.sessionId)).takeOver?.message).toContain("didn't end");
    rig.programs = { ...windowsPrograms, end: () => Promise.reject(new Error("broke off")) };
    await takeOver(claude.sessionId, "now");
    await stageIs(claude.sessionId, "failed");
    const brokenOff = (): Promise<never> => Promise.reject(new Error("broke off"));
    let checks = 0;
    const inspect: typeof windowsPrograms.inspect = (identity) => (checks++ === 0 ? windowsPrograms.inspect(identity) : brokenOff());
    rig.programs = { inspect, end: brokenOff };
    await takeOver(claude.sessionId, "now");
    await waitUntil(() => checks === 2, "the second check");
    await stageIs(claude.sessionId, "failed");
    const launch = { sessionId: claude.sessionId, file: process.execPath, args: ["-v"], cwd: path.join(rig.project, "gone"), env: {}, cols: 80, rows: 24 };
    await expect(rig.ask({ type: "start", launch })).rejects.toThrow(/does not exist/);
    expect(claude.hasEnded()).toBe(false);
    expect(resumeNotes()).toEqual([]);
    expect((await cancel(claude.sessionId)).body).toEqual({});
    expect((await onPhone(claude.sessionId)).takeOver).toBeUndefined();
  }, TEST_LIMIT_MS);

  it("keeps the session suspended and resumable when the resume fails", async () => {
    const claude = await outsideSession();
    fs.writeFileSync(path.join(rig.home, "fail-resume"), "");
    await takeOver(claude.sessionId, "now");
    await stageIs(claude.sessionId, "failed");
    await publishIdle([claude.sessionId], "suspended");
    const session = await onPhone(claude.sessionId);
    expect(session).toMatchObject({ state: "suspended", isHosted: false, takeOver: { stage: "failed" } });
    expect(session.takeOver?.message).toContain("The session is suspended");
    fs.rmSync(path.join(rig.home, "fail-resume"));
    expect((await phone.post(`/v1/sessions/${claude.sessionId}/resume`)).status).toBe(200);
    expect((await onPhone(claude.sessionId)).takeOver).toBeUndefined();
    expectOneWriter();
  }, TEST_LIMIT_MS);

  it("refuses the computer's start while the old program ends, and doesn't resume for a phone that was revoked", async () => {
    const claude = await outsideSession();
    let endNow: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (endNow = resolve));
    rig.programs = { ...windowsPrograms, end: (identity, options) => held.then(() => windowsPrograms.end(identity, options)) };
    await takeOver(claude.sessionId, "now");
    await stageIs(claude.sessionId, "running");
    const launch = { sessionId: claude.sessionId, file: process.execPath, args: ["-v"], cwd: rig.project, env: {}, cols: 80, rows: 24 };
    await expect(rig.ask({ type: "start", launch })).rejects.toThrow(/already running/);
    expect((await cancel(claude.sessionId)).body.error).toBe("takeOverStarted");
    await rig.ask({ type: "revokePhone", phoneId: phone.phoneId });
    endNow();
    await stageIs(claude.sessionId, "failed");
    expect(claude.hasEnded()).toBe(true);
    expect(resumeNotes()).toEqual([]);
  }, TEST_LIMIT_MS);
});