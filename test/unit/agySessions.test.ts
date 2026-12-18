import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { pairAgyLaunches, resumeAgyCommand } from "../../src/agyLaunch";
import { AgySessionScanner, isPresenceHeldOnWindows } from "../../src/agySessions";

const OPEN_ID = "468cbcaf-7c2d-4ad6-be2a-35ffc4334c4d";
const CLOSED_ID = "39bc90ae-5e34-4d07-bbe6-2375084a446f";
const NOW_MS = Date.parse("2026-12-18T14:30:00Z");

const USER_INPUT = (createdAt: string) =>
  `{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"${createdAt}","content":"hi"}\n`;
const PLANNER_REPLY = (createdAt: string) =>
  `{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"${createdAt}","model":"gemini-4-hydrogen-high","content":"PONG"}\n`;

const tempDirs: string[] = [];
afterEach(() => tempDirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function agyHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-agy-"));
  tempDirs.push(home);
  fs.mkdirSync(path.join(home, "presence"));
  fs.mkdirSync(path.join(home, "log"));
  return home;
}

function writeConversation(home: string, conversationId: string, transcript: string): string {
  fs.writeFileSync(path.join(home, "presence", `${conversationId}.lock`), "");
  const logsDir = path.join(home, "brain", conversationId, ".system_generated", "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  const transcriptPath = path.join(logsDir, "transcript.jsonl");
  fs.writeFileSync(transcriptPath, transcript);
  return transcriptPath;
}

function writeProcessLog(home: string, cwd: string, conversationId: string): void {
  fs.writeFileSync(
    path.join(home, "log", "cli-20261218_142700.log"),
    `I1218 08:27:29.5 1 manager.go:799] Initializing CLI store manager for workspace ${cwd}\nI1218 08:27:30.8 1 server.go:1555] Created conversation ${conversationId} (backend=X)\n`,
  );
}

describe("AgySessionScanner", () => {
  it("shows a conversation while its lock is held and drops it once released", async () => {
    const home = agyHome();
    writeConversation(home, OPEN_ID, USER_INPUT("2026-12-18T14:29:50Z") + PLANNER_REPLY("2026-12-18T14:29:55Z"));
    writeConversation(home, CLOSED_ID, USER_INPUT("2026-12-18T14:29:50Z"));
    writeProcessLog(home, "D:\\Code\\repo", OPEN_ID);
    const heldIds = new Set([OPEN_ID]);
    const scanner = new AgySessionScanner(home, async (lockPath) => heldIds.has(path.basename(lockPath, ".lock")));

    const sessions = await scanner.scan(NOW_MS);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ sessionId: OPEN_ID, kind: "antigravity", status: "idle", cwd: "D:\\Code\\repo" });
    heldIds.clear();
    expect(await scanner.scan(NOW_MS + 1_000)).toEqual([]);
  });

  it("goes busy when a new turn is appended and idle when it ends", async () => {
    const home = agyHome();
    const transcriptPath = writeConversation(home, OPEN_ID, USER_INPUT("2026-12-18T14:20:00Z") + PLANNER_REPLY("2026-12-18T14:20:05Z"));
    const scanner = new AgySessionScanner(home, async () => true);
    expect((await scanner.scan(NOW_MS))[0].status).toBe("idle");

    fs.appendFileSync(transcriptPath, USER_INPUT("2026-12-18T14:30:00Z"));
    expect((await scanner.scan(NOW_MS + 1_000))[0].status).toBe("busy");

    fs.appendFileSync(transcriptPath, PLANNER_REPLY("2026-12-18T14:30:05Z"));
    expect((await scanner.scan(NOW_MS + 6_000))[0].status).toBe("idle");
  });

  it("waits for a line still being written before reading it", async () => {
    const home = agyHome();
    const transcriptPath = writeConversation(home, OPEN_ID, PLANNER_REPLY("2026-12-18T14:20:05Z"));
    const scanner = new AgySessionScanner(home, async () => true);
    await scanner.scan(NOW_MS);

    const turnStart = USER_INPUT("2026-12-18T14:30:00Z");
    fs.appendFileSync(transcriptPath, turnStart.slice(0, 20));
    expect((await scanner.scan(NOW_MS + 1_000))[0].status).toBe("idle");

    fs.appendFileSync(transcriptPath, turnStart.slice(20));
    expect((await scanner.scan(NOW_MS + 2_000))[0].status).toBe("busy");
  });

  it("has no row for a held lock whose transcript can't be read", async () => {
    const home = agyHome();
    fs.writeFileSync(path.join(home, "presence", `${OPEN_ID}.lock`), "");
    fs.writeFileSync(path.join(home, "presence", "not-a-conversation.lock"), "");

    expect(await new AgySessionScanner(home, async () => true).scan(NOW_MS)).toEqual([]);
  });

  it("returns nothing when agy has never run", async () => {
    const missingHome = path.join(os.tmpdir(), "overseer-agy-missing-home");

    expect(await new AgySessionScanner(missingHome, async () => true).scan(NOW_MS)).toEqual([]);
  });
});

describe("isPresenceHeldOnWindows", () => {
  it("reads a free lock as not held and a missing one as not held", async () => {
    const home = agyHome();
    const lockPath = path.join(home, "presence", `${OPEN_ID}.lock`);
    fs.writeFileSync(lockPath, "");

    expect(await isPresenceHeldOnWindows(lockPath)).toBe(false);
    expect(await isPresenceHeldOnWindows(path.join(home, "presence", "missing.lock"))).toBe(false);
  });
});

describe("pairAgyLaunches", () => {
  const launchedAtMs = Date.parse("2026-12-18T14:27:29.400Z");
  const session = (sessionId: string, startedAt: string, cwd: string | undefined, isExecRun = false) => ({
    sessionId,
    cwd,
    startedAtMs: Date.parse(startedAt),
    isExecRun,
  });

  it("pairs a launch with the conversation that starts in its folder after it, allowing for whole-second stamps", () => {
    const pairs = pairAgyLaunches([{ cwd: "D:\\Code\\repo\\", launchedAtMs }], [session(OPEN_ID, "2026-12-18T14:27:29Z", "d:/code/repo")]);

    expect(pairs.map((pair) => pair.session.sessionId)).toEqual([OPEN_ID]);
  });

  it("waits for the first prompt, which may come many minutes after the launch", () => {
    const pairs = pairAgyLaunches([{ cwd: "/repo", launchedAtMs }], [session(OPEN_ID, "2026-12-18T14:50:00Z", "/repo")]);

    expect(pairs).toHaveLength(1);
  });

  it("never pairs a headless run, another folder, or a conversation older than the launch", () => {
    const launches = [{ cwd: "/repo", launchedAtMs }];

    expect(pairAgyLaunches(launches, [session(OPEN_ID, "2026-12-18T14:28:00Z", "/repo", true)])).toEqual([]);
    expect(pairAgyLaunches(launches, [session(OPEN_ID, "2026-12-18T14:28:00Z", "/other")])).toEqual([]);
    expect(pairAgyLaunches(launches, [session(OPEN_ID, "2026-12-18T14:20:00Z", "/repo")])).toEqual([]);
  });

  it("pairs on time alone when the folder is unknown", () => {
    expect(pairAgyLaunches([{ cwd: "/repo", launchedAtMs }], [session(OPEN_ID, "2026-12-18T14:28:00Z", undefined)])).toHaveLength(1);
  });
});

describe("resumeAgyCommand", () => {
  it("resumes a conversation by its id with the resolved agy command", () => {
    expect(resumeAgyCommand("'C:/Users/me/AppData/Local/agy/bin/agy.exe'", OPEN_ID)).toBe(
      `'C:/Users/me/AppData/Local/agy/bin/agy.exe' --conversation ${OPEN_ID}`,
    );
    expect(resumeAgyCommand("agy", "not-an-id; rm -rf /")).toBeUndefined();
  });
});
