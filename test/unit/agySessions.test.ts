import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { nextAgyFolderWaitEndMs, pairAgyLaunches, resumeAgyCommand } from "../../src/agyLaunch";
import { AgySessionScanner, PresenceCheck, PresenceState, presenceStateOnWindows } from "../../src/agySessions";

const OPEN_ID = "468cbcaf-7c2d-4ad6-be2a-35ffc4334c4d";
const CLOSED_ID = "39bc90ae-5e34-4d07-bbe6-2375084a446f";
const NOW_MS = Date.parse("2026-12-18T14:30:00Z");
const DAY_MS = 24 * 60 * 60_000;
const HOLDS_EVERY_LOCK: PresenceCheck = async () => "held";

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
  setModifiedMs(transcriptPath, NOW_MS);
  return transcriptPath;
}

function setModifiedMs(filePath: string, modifiedMs: number): void {
  fs.utimesSync(filePath, new Date(modifiedMs), new Date(modifiedMs));
}

function errorWithCode(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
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
    const scanner = new AgySessionScanner(home, async (lockPath) => (heldIds.has(path.basename(lockPath, ".lock")) ? "held" : "free"));

    const sessions = await scanner.scan(NOW_MS);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ sessionId: OPEN_ID, kind: "antigravity", status: "idle", cwd: "D:\\Code\\repo" });
    heldIds.clear();
    expect(await scanner.scan(NOW_MS + 1_000)).toEqual([]);
  });

  it("goes busy when a new turn is appended and idle when it ends", async () => {
    const home = agyHome();
    const transcriptPath = writeConversation(home, OPEN_ID, USER_INPUT("2026-12-18T14:20:00Z") + PLANNER_REPLY("2026-12-18T14:20:05Z"));
    const scanner = new AgySessionScanner(home, HOLDS_EVERY_LOCK);
    expect((await scanner.scan(NOW_MS))[0].status).toBe("idle");

    fs.appendFileSync(transcriptPath, USER_INPUT("2026-12-18T14:30:00Z"));
    expect((await scanner.scan(NOW_MS + 1_000))[0].status).toBe("busy");

    fs.appendFileSync(transcriptPath, PLANNER_REPLY("2026-12-18T14:30:05Z"));
    expect((await scanner.scan(NOW_MS + 6_000))[0].status).toBe("idle");
  });

  it("waits for a line still being written before reading it", async () => {
    const home = agyHome();
    const transcriptPath = writeConversation(home, OPEN_ID, PLANNER_REPLY("2026-12-18T14:20:05Z"));
    const scanner = new AgySessionScanner(home, HOLDS_EVERY_LOCK);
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

    expect(await new AgySessionScanner(home, HOLDS_EVERY_LOCK).scan(NOW_MS)).toEqual([]);
  });

  it("returns nothing when agy has never run", async () => {
    const missingHome = path.join(os.tmpdir(), "overseer-agy-missing-home");

    expect(await new AgySessionScanner(missingHome, HOLDS_EVERY_LOCK).scan(NOW_MS)).toEqual([]);
  });

  it("keeps the last known presence when a lock can't be read, and drops the row once it reads free", async () => {
    const home = agyHome();
    writeConversation(home, OPEN_ID, USER_INPUT("2026-12-18T14:20:00Z") + PLANNER_REPLY("2026-12-18T14:20:05Z"));
    let presenceState: PresenceState = "held";
    const scanner = new AgySessionScanner(home, async () => presenceState);
    expect(await scanner.scan(NOW_MS)).toHaveLength(1);

    presenceState = "unreadable";
    expect(await scanner.scan(NOW_MS + 1_000)).toHaveLength(1);

    presenceState = "free";
    expect(await scanner.scan(NOW_MS + 2_000)).toEqual([]);
  });

  it("finds a held lock whose transcript and process log are old, as after a reload with agy open for weeks", async () => {
    const home = agyHome();
    const oldTranscriptPath = writeConversation(home, OPEN_ID, USER_INPUT("2026-11-01T10:00:00Z") + PLANNER_REPLY("2026-11-01T10:00:05Z"));
    setModifiedMs(oldTranscriptPath, NOW_MS - 30 * DAY_MS);

    const sessions = await new AgySessionScanner(home, HOLDS_EVERY_LOCK).scan(NOW_MS);

    expect(sessions.map((liveSession) => liveSession.sessionId)).toEqual([OPEN_ID]);
  });

  it("rechecks an old closed lock only every few minutes, and a recent one every scan", async () => {
    const home = agyHome();
    writeConversation(home, OPEN_ID, USER_INPUT("2026-12-18T14:20:00Z"));
    const oldTranscriptPath = writeConversation(home, CLOSED_ID, USER_INPUT("2026-11-01T10:00:00Z"));
    setModifiedMs(oldTranscriptPath, NOW_MS - 30 * DAY_MS);
    const checkedIds: string[] = [];
    const scanner = new AgySessionScanner(home, async (lockPath) => {
      const conversationId = path.basename(lockPath, ".lock");
      checkedIds.push(conversationId);
      return conversationId === OPEN_ID ? "held" : "free";
    });
    const checkedIdsOfScanAt = async (scanMs: number): Promise<string[]> => {
      checkedIds.length = 0;
      await scanner.scan(scanMs);
      return [...checkedIds].sort();
    };

    expect(await checkedIdsOfScanAt(NOW_MS)).toEqual([OPEN_ID, CLOSED_ID].sort());
    expect(await checkedIdsOfScanAt(NOW_MS + 60_000)).toEqual([OPEN_ID]);
    expect(await checkedIdsOfScanAt(NOW_MS + 5 * 60_000)).toEqual([OPEN_ID, CLOSED_ID].sort());
  });

  it("never shows an old lock whose state can't be read", async () => {
    const home = agyHome();
    const oldTranscriptPath = writeConversation(home, OPEN_ID, USER_INPUT("2026-11-01T10:00:00Z"));
    setModifiedMs(oldTranscriptPath, NOW_MS - 30 * DAY_MS);

    expect(await new AgySessionScanner(home, async () => "unsupported").scan(NOW_MS)).toEqual([]);
  });

  it("reads the folder from the head of a process log over 1 MiB", async () => {
    const home = agyHome();
    writeConversation(home, OPEN_ID, USER_INPUT("2026-12-18T14:20:00Z") + PLANNER_REPLY("2026-12-18T14:20:05Z"));
    writeProcessLog(home, "D:\\Code\\big-repo", OPEN_ID);
    const fillerLine = `I1218 08:27:31.0 1 server.go:9] ${"x".repeat(100)}\n`;
    fs.appendFileSync(path.join(home, "log", "cli-20261218_142700.log"), fillerLine.repeat(Math.ceil((1.5 * 1024 * 1024) / fillerLine.length)));

    const sessions = await new AgySessionScanner(home, HOLDS_EVERY_LOCK).scan(NOW_MS);

    expect(sessions[0]).toMatchObject({ sessionId: OPEN_ID, cwd: "D:\\Code\\big-repo" });
  });
});

describe("presenceStateOnWindows", () => {
  it("reads a free lock and a missing one as free", async () => {
    const home = agyHome();
    const lockPath = path.join(home, "presence", `${OPEN_ID}.lock`);
    fs.writeFileSync(lockPath, "");

    expect(await presenceStateOnWindows(lockPath)).toBe("free");
    expect(await presenceStateOnWindows(path.join(home, "presence", "missing.lock"))).toBe("free");
  });

  it("reads EBUSY as held and any other read error as unreadable", async () => {
    const failingRead = (code: string) => async () => {
      throw errorWithCode(code);
    };

    expect(await presenceStateOnWindows("lock", failingRead("EBUSY"))).toBe("held");
    expect(await presenceStateOnWindows("lock", failingRead("EPERM"))).toBe("unreadable");
    expect(await presenceStateOnWindows("lock", failingRead("ENOENT"))).toBe("free");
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

  it("waits for an unknown folder, pairing on time alone only once the window ends", () => {
    const launches = [{ cwd: "/repo", launchedAtMs }];
    const folderless = [session(OPEN_ID, "2026-12-18T14:28:00Z", undefined)];

    expect(pairAgyLaunches(launches, folderless, launchedAtMs + 60_000)).toEqual([]);
    expect(pairAgyLaunches(launches, [session(OPEN_ID, "2026-12-18T14:28:00Z", "/repo")], launchedAtMs + 60_000)).toHaveLength(1);
    expect(pairAgyLaunches(launches, folderless, launchedAtMs + 30 * 60_000)).toHaveLength(1);
  });

  it("names when the earliest folder wait ends, so pairing is retried then with nothing else changing", () => {
    const launches = [
      { cwd: "/repo", launchedAtMs: launchedAtMs + 60_000 },
      { cwd: "/repo", launchedAtMs },
    ];

    expect(nextAgyFolderWaitEndMs(launches, launchedAtMs + 1_000)).toBe(launchedAtMs + 30 * 60_000);
    expect(nextAgyFolderWaitEndMs(launches, launchedAtMs + 30 * 60_000)).toBe(launchedAtMs + 31 * 60_000);
    expect(nextAgyFolderWaitEndMs(launches, launchedAtMs + 31 * 60_000)).toBeUndefined();
    expect(nextAgyFolderWaitEndMs([], launchedAtMs)).toBeUndefined();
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
