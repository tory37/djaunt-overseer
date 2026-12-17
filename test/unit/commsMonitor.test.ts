import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommsAlert } from "../../src/commsModel";
import { CommsMonitor, FIRED_ALERT_TTL_MS, newestLinesWithinBytes, trimEventsFile, unfiredAlerts } from "../../src/commsMonitor";
import { LiveSession } from "../../src/liveParse";
import { KeyValueStore } from "../../src/registry";
import { EventEmitter } from "../fakes/vscode";
import { liveSession, MINUTE_MS, NOW_MS } from "./commsFixtures";

const DAY_MS = 24 * 60 * 60_000;

function alert(key: string): CommsAlert {
  return { key, kind: "BLOCKED", text: `${key} is blocked`, conversationId: undefined, threadId: key };
}

class MemoryStore implements KeyValueStore {
  readonly values = new Map<string, unknown>();
  get<Value>(key: string): Value | undefined {
    return this.values.get(key) as Value | undefined;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }
}

class FakeLiveSessions {
  sessions: LiveSession[] = [];
  allCallCount = 0;
  private readonly emitter = new EventEmitter<void>();
  onDidChange = this.emitter.event;
  all(): LiveSession[] {
    this.allCallCount += 1;
    return this.sessions;
  }
}

function sendLine(atMs: number, sessionId: string, to: string): string {
  const payload = { session_id: sessionId, tool_name: "SendMessage", tool_input: { to, message: "hello" }, tool_response: { success: true } };
  return JSON.stringify({ ts: atMs, payload });
}

// A rescan asked for while one runs joins it, so the second await is the first pass sure to start after the caller's change.
async function rescanAfterChange(monitor: CommsMonitor): Promise<void> {
  await monitor.rescan();
  await monitor.rescan();
}

describe("unfiredAlerts", () => {
  it("fires each key once, and again only after its stored time passes the TTL", () => {
    const first = unfiredAlerts([alert("a")], {}, NOW_MS);
    expect(first.newAlerts.map((fired) => fired.key)).toEqual(["a"]);
    const again = unfiredAlerts([alert("a")], first.firedAlertTimes, NOW_MS + MINUTE_MS);
    expect(again.newAlerts).toEqual([]);
    const expired = unfiredAlerts([alert("a")], first.firedAlertTimes, NOW_MS + FIRED_ALERT_TTL_MS + 1);
    expect(expired.newAlerts.map((fired) => fired.key)).toEqual(["a"]);
  });

  it("prunes expired and malformed stored times", () => {
    const { firedAlertTimes } = unfiredAlerts([], { old: NOW_MS - FIRED_ALERT_TTL_MS - 1, kept: NOW_MS, bad: "x" as never }, NOW_MS);
    expect(firedAlertTimes).toEqual({ kept: NOW_MS });
  });
});

describe("trimEventsFile", () => {
  let tempDir: string;
  let eventsFile: string;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "comms-trim-"));
    eventsFile = path.join(tempDir, "events.jsonl");
  });
  afterEach(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  it("leaves a file under the limit alone", async () => {
    fs.writeFileSync(eventsFile, `${sendLine(NOW_MS - 2 * DAY_MS, "s", "p")}\n`);
    expect(await trimEventsFile(eventsFile, NOW_MS, 1024 * 1024)).toBe(false);
    expect(fs.readFileSync(eventsFile, "utf8")).toContain("hello");
  });

  it("rewrites a file over the limit with only the lines within retention, as a new file", async () => {
    const recentLine = sendLine(NOW_MS - MINUTE_MS, "s", "p");
    const oldLine = sendLine(NOW_MS - 2 * DAY_MS, "s", "p");
    fs.writeFileSync(eventsFile, [oldLine, oldLine, oldLine, recentLine, ""].join("\n"));
    const inodeBefore = fs.statSync(eventsFile).ino;
    const capThatFitsOneLineInHalf = 2 * (Buffer.byteLength(recentLine) + 1);
    expect(await trimEventsFile(eventsFile, NOW_MS, capThatFitsOneLineInHalf)).toBe(true);
    expect(fs.readFileSync(eventsFile, "utf8")).toBe(`${recentLine}\n`);
    expect(fs.statSync(eventsFile).ino).not.toBe(inodeBefore);
    expect(fs.existsSync(`${eventsFile}.trim`)).toBe(false);
  });

  it("skips while another window holds the trim, and clears an abandoned one", async () => {
    fs.writeFileSync(eventsFile, `${sendLine(NOW_MS - 2 * DAY_MS, "s", "p")}\n`);
    const tempFile = `${eventsFile}.trim`;
    fs.writeFileSync(tempFile, "");
    expect(await trimEventsFile(eventsFile, Date.now(), 10)).toBe(false);
    expect(fs.existsSync(tempFile)).toBe(true);
    expect(await trimEventsFile(eventsFile, Date.now() + 2 * MINUTE_MS, 10)).toBe(false);
    expect(fs.existsSync(tempFile)).toBe(false);
  });
});

describe("CommsMonitor", () => {
  let claudeHome: string;
  let inboxDir: string;
  let eventsFile: string;
  let monitor: CommsMonitor | undefined;
  const log = { appendLine: () => undefined };

  beforeEach(() => {
    claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), "comms-home-"));
    inboxDir = path.join(claudeHome, "inbox");
    const eventsDir = path.join(claudeHome, "overseer", "comms");
    fs.mkdirSync(eventsDir, { recursive: true });
    eventsFile = path.join(eventsDir, "events.jsonl");
  });
  afterEach(() => {
    monitor?.dispose();
    monitor = undefined;
    fs.rmSync(claudeHome, { recursive: true, force: true });
  });

  it("does nothing after dispose, a queued rescan included", async () => {
    const liveSessions = new FakeLiveSessions();
    monitor = new CommsMonitor(claudeHome, inboxDir, liveSessions, new MemoryStore(), log);
    const firstRescan = monitor.rescan();
    void monitor.rescan();
    monitor.dispose();
    await firstRescan;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(liveSessions.allCallCount).toBe(0);
    fs.writeFileSync(eventsFile, `${sendLine(Date.now(), "s", "p")}\n`);
    await monitor.rescan();
    expect(liveSessions.allCallCount).toBe(0);
    expect(monitor.model.feed).toEqual([]);
  });

  it("fires an alert once across monitors that share a store", async () => {
    const store = new MemoryStore();
    const threadDir = path.join(inboxDir, "20261217-auth");
    fs.mkdirSync(threadDir, { recursive: true });
    fs.writeFileSync(path.join(threadDir, "state"), "BLOCKED\n");
    fs.writeFileSync(path.join(threadDir, "log.md"), "- 1 release -> p1 BLOCKED: need a key\n");
    const firedKeys: string[] = [];
    monitor = new CommsMonitor(claudeHome, inboxDir, new FakeLiveSessions(), store, log);
    monitor.onAlert((fired) => firedKeys.push(fired.key));
    await rescanAfterChange(monitor);
    const secondWindow = new CommsMonitor(claudeHome, inboxDir, new FakeLiveSessions(), store, log);
    secondWindow.onAlert((fired) => firedKeys.push(fired.key));
    await rescanAfterChange(secondWindow);
    secondWindow.dispose();
    expect(firedKeys).toEqual(["blocked:20261217-auth:1"]);
  });

  it("remembers a session's name after it ends, and counts sends too large to read", async () => {
    const liveSessions = new FakeLiveSessions();
    liveSessions.sessions = [liveSession("sid-a", "alpha"), liveSession("sid-b", "beta")];
    fs.writeFileSync(eventsFile, "");
    monitor = new CommsMonitor(claudeHome, inboxDir, liveSessions, new MemoryStore(), log);
    await rescanAfterChange(monitor);
    liveSessions.sessions = [liveSession("sid-b", "beta")];
    const nowMs = Date.now();
    fs.appendFileSync(eventsFile, `${sendLine(nowMs, "sid-a", "beta")}\n${sendLine(nowMs, "sid-a", "beta").slice(0, 40)}\n`);
    await rescanAfterChange(monitor);
    expect(monitor.model.feed.map((item) => item.from.name)).toEqual(["alpha"]);
    expect(monitor.model.unreadableSendCount).toBe(1);
  });

  it("reads a replaced file from the start", async () => {
    const nowMs = Date.now();
    fs.writeFileSync(eventsFile, `${sendLine(nowMs, "sid-a", "beta")}\n${sendLine(nowMs + 1, "sid-a", "beta")}\n`);
    monitor = new CommsMonitor(claudeHome, inboxDir, new FakeLiveSessions(), new MemoryStore(), log);
    await rescanAfterChange(monitor);
    expect(monitor.model.feed).toHaveLength(2);
    const replacement = `${eventsFile}.new`;
    const longerLine = sendLine(nowMs + 2, "sid-c", "delta-with-a-longer-name-to-pass-the-old-size");
    fs.writeFileSync(replacement, `${longerLine}\n${longerLine.replace("sid-c", "sid-d")}\n`);
    fs.renameSync(replacement, eventsFile);
    await rescanAfterChange(monitor);
    expect(monitor.model.feed.map((item) => item.from.key).sort()).toEqual(["sid-c", "sid-d"]);
  });
});

describe("newestLinesWithinBytes", () => {
  it("keeps the newest lines that fit, so a trim always shrinks the file", () => {
    const lines = ["a".repeat(9), "b".repeat(9), "c".repeat(9)];
    expect(newestLinesWithinBytes(lines, 20)).toEqual(["b".repeat(9), "c".repeat(9)]);
  });

  it("keeps nothing when the newest line alone is too big", () => {
    expect(newestLinesWithinBytes(["x".repeat(50)], 20)).toEqual([]);
  });
});
