import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgyUsageAnswer, askAgyUsage, hasUsageCommand, parseAgyUsage } from "../../src/agyLimits";
import { claudeLimitsDir, parseClaudeLimits, readClaudeLimits } from "../../src/claudeLimits";
import { codexLimitsOfLine, CodexLimitsReader } from "../../src/codexLimits";
import { rolloutDayDirs } from "../../src/codexRollout";
import { aiUsageAt, MeasuredWindow, percentOf, windowKindOf, windowsAt } from "../../src/usageLimits";
import { UsageReader } from "../../src/usageReader";

const NOW_MS = Date.parse("2026-12-18T12:00:00.000Z");
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-usage-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

function measured(changes: Partial<MeasuredWindow> = {}): MeasuredWindow {
  return { kind: "short", windowMinutes: 300, group: null, usedPercent: 40, resetsAtMs: NOW_MS + HOUR_MS, measuredAtMs: NOW_MS - MINUTE_MS, ...changes };
}

describe("the usage model", () => {
  it("names a window by its length", () => {
    expect([299, 300, 1440, 10_079, 10_080, 2_880, 43_200].map(windowKindOf)).toEqual(["short", "short", "short", "weekly", "weekly", "other", "other"]);
  });

  it("never turns a missing number into 0%", () => {
    expect([undefined, null, "5", NaN, -1, Infinity].map(percentOf)).toEqual(Array(6).fill(undefined));
    expect([0, 12.345, 130].map(percentOf)).toEqual([0, 12.35, 100]);
  });

  it("shows no number for a window that has reset since it was measured", () => {
    const [before, after] = [NOW_MS + HOUR_MS - 1, NOW_MS + HOUR_MS].map((nowMs) => windowsAt([measured()], nowMs)[0].usedPercent);
    expect([before, after]).toEqual([40, null]);
  });

  it("takes a window without a reset time as reset once its whole length has passed", () => {
    const window = measured({ resetsAtMs: null, measuredAtMs: NOW_MS });
    expect(windowsAt([window], NOW_MS + 5 * HOUR_MS - 1)[0].usedPercent).toBe(40);
    expect(windowsAt([window], NOW_MS + 5 * HOUR_MS)[0].usedPercent).toBeNull();
  });

  it("allows small clock differences, and leaves out a number from a clock that was wrong", () => {
    expect(windowsAt([measured({ measuredAtMs: NOW_MS + MINUTE_MS })], NOW_MS)[0].measuredAtMs).toBe(NOW_MS);
    expect(aiUsageAt("codex", [measured({ measuredAtMs: NOW_MS + HOUR_MS })], "noData", NOW_MS)).toEqual({ ai: "codex", windows: [], unavailable: "noData" });
  });

  it("says why there is nothing to show, and drops numbers over a week old", () => {
    expect(aiUsageAt("agy", [], "tooOld", NOW_MS).unavailable).toBe("tooOld");
    expect(aiUsageAt("agy", [measured()], "failed", NOW_MS).unavailable).toBeNull();
    expect(windowsAt([measured({ measuredAtMs: NOW_MS - 8 * DAY_MS })], NOW_MS)).toEqual([]);
  });
});

function limitsLine(usedPercent: number, measuredAtMs: number, changes: object = {}): string {
  const window = (used: number, minutes: number, resetsAtMs: number) => ({ used_percent: used, window_minutes: minutes, resets_at: resetsAtMs / 1000 });
  const rate_limits = {
    limit_id: "codex",
    primary: window(usedPercent, 300, NOW_MS + HOUR_MS),
    secondary: window(7, 10_080, NOW_MS + DAY_MS),
    ...changes,
  };
  return JSON.stringify({ timestamp: new Date(measuredAtMs).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits } });
}

function rolloutFile(name: string, daysBack = 0): string {
  const directory = path.join(home, "sessions", ...(rolloutDayDirs(NOW_MS, daysBack + 1).at(-1) as string).split("/"));
  fs.mkdirSync(directory, { recursive: true });
  return path.join(directory, `rollout-${name}.jsonl`);
}

describe("Codex limits", () => {
  it("come from a token count in the session log", () => {
    expect(codexLimitsOfLine(limitsLine(12, NOW_MS))).toEqual([
      measured({ usedPercent: 12, measuredAtMs: NOW_MS }),
      measured({ kind: "weekly", windowMinutes: 10_080, usedPercent: 7, resetsAtMs: NOW_MS + DAY_MS, measuredAtMs: NOW_MS }),
    ]);
  });

  it("are named by their length, not their place, and one can be missing", () => {
    const weeklyFirst = { primary: { used_percent: 3, window_minutes: 10_080, resets_at: 1 }, secondary: null };
    expect(codexLimitsOfLine(limitsLine(0, NOW_MS, weeklyFirst))).toMatchObject([{ kind: "weekly", usedPercent: 3 }]);
  });

  it("are read from the older formats, without an id and with the seconds to a reset", () => {
    const older = { limit_id: undefined, primary: { used_percent: 3, window_minutes: 299, resets_in_seconds: 60 }, secondary: undefined };
    expect(codexLimitsOfLine(limitsLine(0, NOW_MS, older))).toMatchObject([{ kind: "short", resetsAtMs: NOW_MS + MINUTE_MS }]);
    const oldest = { limit_id: undefined, primary: undefined, secondary: undefined, primary_used_percent: 4, primary_window_minutes: 300 };
    expect(codexLimitsOfLine(limitsLine(0, NOW_MS, oldest))).toBeUndefined();
  });

  it("are skipped when malformed, for another limit, or only quoted in a message", () => {
    const quoted = JSON.stringify({ timestamp: "2026-12-18T12:00:00Z", type: "response_item", payload: { type: "message", text: limitsLine(1, NOW_MS), rate_limits: {} } });
    const lines = [
      "",
      '{"rate_limits"',
      '{"rate_limits":7}',
      '{"type":"event_msg","payload":{"type":"token_count","rate_limits":null}}',
      quoted,
      limitsLine(1, NOW_MS, { limit_id: "one-model" }),
      limitsLine(1, NOW_MS, { primary: null, secondary: null }),
      limitsLine(1, NOW_MS, { primary: { used_percent: "9", window_minutes: 300 }, secondary: [] }),
      limitsLine(1, NOW_MS).replace(/"timestamp":"[^"]+"/, '"timestamp":"soon"'),
    ];
    expect(lines.map(codexLimitsOfLine)).toEqual(lines.map(() => undefined));
  });

  it("are the newest of all sessions, also from one resumed days after it started", async () => {
    fs.writeFileSync(rolloutFile("new"), `${limitsLine(10, NOW_MS - HOUR_MS)}\n`);
    fs.writeFileSync(rolloutFile("resumed", 6), `${limitsLine(1, NOW_MS - 6 * DAY_MS)}\n${limitsLine(30, NOW_MS - MINUTE_MS)}\n{"type":"other"}\n`);
    fs.writeFileSync(rolloutFile("wrong-clock"), `${limitsLine(99, NOW_MS + DAY_MS)}\n`);
    expect((await new CodexLimitsReader(home).read(NOW_MS))[0].usedPercent).toBe(30);
  });

  it("are none without a Codex folder", async () => {
    expect(await new CodexLimitsReader(path.join(home, "missing")).read(NOW_MS)).toEqual([]);
  });

  it("are found in a huge log by reading only its end, and then only what was added", async () => {
    const file = rolloutFile("huge");
    const filler = `${JSON.stringify({ type: "response_item", payload: "x".repeat(1000) })}\n`;
    fs.writeFileSync(file, filler.repeat(30_000) + `${limitsLine(20, NOW_MS - HOUR_MS)}\n` + filler.repeat(200));
    let readBytes = 0;
    const open = fs.promises.open;
    vi.spyOn(fs.promises, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle) as (...readArgs: unknown[]) => Promise<{ bytesRead: number }>;
      handle.read = (async (...readArgs: unknown[]) => {
        const result = await read(...readArgs);
        readBytes += result.bytesRead;
        return result;
      }) as typeof handle.read;
      return handle;
    });
    const reader = new CodexLimitsReader(home);
    expect((await reader.read(NOW_MS))[0].usedPercent).toBe(20);
    expect(readBytes).toBeLessThan(1024 * 1024);

    readBytes = 0;
    await reader.read(NOW_MS);
    expect(readBytes).toBe(0);

    const line = limitsLine(21, NOW_MS - MINUTE_MS);
    fs.appendFileSync(file, line.slice(0, 40));
    expect((await reader.read(NOW_MS))[0].usedPercent).toBe(20);
    fs.appendFileSync(file, `${line.slice(40)}\n`);
    expect((await reader.read(NOW_MS))[0].usedPercent).toBe(21);
    expect(readBytes).toBeLessThan(2_000);
  });

  it("survive a log that is replaced by a shorter one", async () => {
    const file = rolloutFile("replaced");
    fs.writeFileSync(file, `${"x".repeat(500)}\n${limitsLine(20, NOW_MS - HOUR_MS)}\n`);
    const reader = new CodexLimitsReader(home);
    await reader.read(NOW_MS);
    fs.writeFileSync(file, `${limitsLine(5, NOW_MS)}\n`);
    expect((await reader.read(NOW_MS))[0].usedPercent).toBe(5);
  });
});

function agyOutput(buckets: object[], name: unknown = "Gemini Models"): string {
  return JSON.stringify({ status: "SUCCESS", response: "…", command: { name: "usage", data: { description: "…", groups: [{ name, buckets }] } } });
}

describe("Antigravity limits", () => {
  it("come from what is left of each group's windows", () => {
    const output = agyOutput([
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.718, reset_time: "2026-12-19T12:00:00Z" },
      { id: "gemini-5h", window: "5h", remaining_fraction: 1 },
    ]);
    const shared = { group: "Gemini Models", measuredAtMs: NOW_MS };
    expect(parseAgyUsage(output, NOW_MS)).toEqual([
      measured({ ...shared, kind: "weekly", windowMinutes: 10_080, usedPercent: 28.2, resetsAtMs: NOW_MS + DAY_MS }),
      measured({ ...shared, usedPercent: 0, resetsAtMs: null }),
    ]);
  });

  it("leave out a bucket that is disabled, malformed or of an unknown length", () => {
    const buckets = [
      { window: "5h", remaining_fraction: 0, disabled: true },
      { window: "5h" },
      { window: "5h", remaining_fraction: 1.5 },
      { window: "5h", remaining_fraction: "0.5" },
      { window: "sometimes", remaining_fraction: 0.5 },
      null as unknown as object,
    ];
    expect(parseAgyUsage(agyOutput(buckets), NOW_MS)).toEqual([]);
    const odd = parseAgyUsage(agyOutput([{ window: "5h", remaining_fraction: 0.5, reset_time: "soon" }], 7), NOW_MS);
    expect(odd).toMatchObject([{ group: null, usedPercent: 50, resetsAtMs: null }]);
  });

  it("are unknown for any other answer", () => {
    for (const output of ["", "Please sign in", "[]", "{}", '{"command":null}', '{"command":{"data":{"groups":{}}}}']) {
      expect(parseAgyUsage(output, NOW_MS)).toBeUndefined();
    }
  });

  it("are asked for only from a version that has the command", async () => {
    expect(["1.5.22", "1.6.0", "agy version 2.0.0"].map(hasUsageCommand)).toEqual([true, true, true]);
    expect(["1.5.21", "1.4.99", "0.9.30", "unknown"].map(hasUsageCommand)).toEqual([false, false, false, false]);
    const calls: string[][] = [];
    const runWith = (version: string) => async (_binary: string, args: string[]) => {
      calls.push(args);
      return args[0] === "--version" ? version : "{}";
    };
    expect(await askAgyUsage(async () => "agy", runWith("1.5.0"))).toEqual({ gap: "tooOld" });
    expect(calls).toEqual([["--version"]]);
    expect(await askAgyUsage(async () => "agy", runWith("1.6.0"))).toEqual({ output: "{}" });
    expect(calls.at(-1)).toEqual(["usage", "--json"]);
  });

  it("say when agy is missing or fails", async () => {
    expect(await askAgyUsage(async () => undefined)).toEqual({ gap: "notInstalled" });
    expect(await askAgyUsage(async () => path.join(home, "no-such-agy"))).toEqual({ gap: "failed" });
  });
});

function writeClaudeLimits(sessionId: string, limits: object | string): string {
  fs.mkdirSync(claudeLimitsDir(home), { recursive: true });
  const file = path.join(claudeLimitsDir(home), `${sessionId}.json`);
  fs.writeFileSync(file, typeof limits === "string" ? limits : JSON.stringify(limits));
  return file;
}

describe("Claude limits", () => {
  const fiveHour = { used_percentage: 23.5, resets_at: (NOW_MS + HOUR_MS) / 1000 };
  const sevenDay = { used_percentage: 41.2, resets_at: (NOW_MS + DAY_MS) / 1000 };
  const measuredAt = (msAgo: number): number => (NOW_MS - msAgo) / 1000;

  it("take each window's newest number from any session", async () => {
    writeClaudeLimits("a", { measured_at: measuredAt(HOUR_MS), five_hour: fiveHour, seven_day: { ...sevenDay, used_percentage: 40 } });
    writeClaudeLimits("b", { measured_at: measuredAt(MINUTE_MS), seven_day: sevenDay });
    writeClaudeLimits("ahead", { measured_at: measuredAt(-DAY_MS), five_hour: { ...fiveHour, used_percentage: 99 } });
    expect(await readClaudeLimits(home, NOW_MS)).toEqual([
      measured({ usedPercent: 23.5, measuredAtMs: NOW_MS - HOUR_MS }),
      measured({ kind: "weekly", windowMinutes: 10_080, usedPercent: 41.2, resetsAtMs: NOW_MS + DAY_MS, measuredAtMs: NOW_MS - MINUTE_MS }),
    ]);
  });

  it("are none when no session has written any, or for malformed files", async () => {
    expect(await readClaudeLimits(home, NOW_MS)).toEqual([]);
    for (const text of ["", "null", "{", '{"five_hour":{"used_percentage":1}}', '{"measured_at":1,"five_hour":{"resets_at":1},"seven_day":7}']) {
      expect(parseClaudeLimits(text)).toEqual([]);
    }
  });

  it("delete their files after a week, and nothing else in the folder", async () => {
    const old = writeClaudeLimits("old", { measured_at: 1 });
    const other = path.join(claudeLimitsDir(home), "notes.txt");
    fs.writeFileSync(other, "");
    const oldTime = new Date(NOW_MS - 9 * DAY_MS);
    [old, other].forEach((file) => fs.utimesSync(file, oldTime, oldTime));
    await readClaudeLimits(home, NOW_MS);
    expect(fs.readdirSync(claudeLimitsDir(home))).toEqual(["notes.txt"]);
  });
});

describe("the usage reader", () => {
  const agyAnswer = (remaining: number): AgyUsageAnswer => ({ output: agyOutput([{ window: "weekly", remaining_fraction: remaining }]) });

  function readerWith(answers: AgyUsageAnswer[]) {
    const clock = { nowMs: NOW_MS };
    let asks = 0;
    const askAgy = async (): Promise<AgyUsageAnswer> => answers[Math.min(asks++, answers.length - 1)];
    const reader = new UsageReader({ claudeHome: home, codexHome: home, askAgy, nowMs: () => clock.nowMs });
    return { reader, clock, askCount: () => asks };
  }

  it("reads nothing until it is asked, and says why each AI has no numbers", async () => {
    const { reader, askCount } = readerWith([{ gap: "notInstalled" }]);
    expect(reader.report()).toBeUndefined();
    expect(askCount()).toBe(0);
    expect(await reader.check()).toEqual({
      readAtMs: NOW_MS,
      ais: [
        { ai: "claude", windows: [], unavailable: "noData" },
        { ai: "codex", windows: [], unavailable: "noData" },
        { ai: "agy", windows: [], unavailable: "notInstalled" },
      ],
    });
  });

  it("asks agy once for checks at the same time, and then every 5 minutes, or 1 when the user asks", async () => {
    const { reader, clock, askCount } = readerWith([agyAnswer(0.5)]);
    await Promise.all([reader.check(), reader.check({ isAskedFor: true })]);
    clock.nowMs += MINUTE_MS - 1;
    await reader.check({ isAskedFor: true });
    expect(askCount()).toBe(1);
    clock.nowMs += 1;
    await reader.check();
    expect(askCount()).toBe(1);
    await reader.check({ isAskedFor: true });
    expect(askCount()).toBe(2);
    clock.nowMs += 5 * MINUTE_MS;
    await reader.check();
    expect(askCount()).toBe(3);
  });

  it("answers with numbers written while an earlier check was reading", async () => {
    const { reader } = readerWith([{ gap: "notInstalled" }]);
    let finishRead = (): void => undefined;
    const readEnd = new Promise<void>((resolve) => (finishRead = resolve));
    vi.spyOn(fs.promises, "readdir").mockImplementationOnce(() => readEnd.then(() => []));
    const earlier = reader.check();
    writeClaudeLimits("a", { measured_at: NOW_MS / 1000, five_hour: { used_percentage: 9, resets_at: NOW_MS / 1000 + 60 } });
    const asked = reader.check({ isAskedFor: true });
    finishRead();
    await earlier;
    expect((await asked).ais[0].windows).toMatchObject([{ usedPercent: 9 }]);
  });

  it("keeps the last numbers and their age when agy fails, until their window has reset", async () => {
    const { reader, clock } = readerWith([agyAnswer(0.5), { output: "Please sign in" }, { gap: "failed" }]);
    await reader.check();
    clock.nowMs += HOUR_MS;
    const { ais } = await reader.check();
    expect(ais[2]).toMatchObject({ unavailable: null, windows: [{ usedPercent: 50, measuredAtMs: NOW_MS }] });
    clock.nowMs += 7 * DAY_MS;
    expect(reader.report()?.ais[2].windows[0].usedPercent).toBeNull();
    clock.nowMs += 2 * DAY_MS;
    expect((await reader.check()).ais[2]).toEqual({ ai: "agy", windows: [], unavailable: "failed" });
  });
});
