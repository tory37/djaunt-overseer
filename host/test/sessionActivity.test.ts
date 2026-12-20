import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compactHookPaths } from "../../src/compactHooks";
import { rolloutDayDirs } from "../../src/codexRollout";
import { PhoneSession } from "../src/phoneProtocol";
import { codexContextOfLine, CompactionWatch, ContextReader } from "../src/sessionActivity";
import { TranscriptFiles } from "../src/transcriptFiles";
import { PhoneRig } from "./phoneRig";

let rig: PhoneRig;

beforeEach(async () => {
  rig = await PhoneRig.start();
});

afterEach(() => rig.stop());

const homes = (): { claude: string; codex: string; agy: string } => ({
  claude: path.join(rig.home, ".claude"),
  codex: path.join(rig.home, ".codex"),
  agy: path.join(rig.home, ".agy"),
});

const tokenLine = (totalTokens: number, windowTokens: number | null = 200_000): string =>
  JSON.stringify({
    type: "event_msg",
    payload: { type: "token_count", info: { last_token_usage: { total_tokens: totalTokens }, model_context_window: windowTokens } },
  });

describe("a compaction", () => {
  const sessionId = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
  let markerFile: string;
  let compactions: CompactionWatch;

  beforeEach(() => {
    const { markerDir } = compactHookPaths(homes().claude);
    fs.mkdirSync(markerDir, { recursive: true });
    markerFile = path.join(markerDir, sessionId);
    fs.writeFileSync(markerFile, "");
    compactions = new CompactionWatch(homes().claude);
  });

  const check = (status: string | undefined, atMs = Date.now()): boolean => {
    compactions.update(compactions.markedIds(atMs), () => status, atMs);
    return compactions.isCompacting(sessionId);
  };

  it("shows while its turn runs, until the hook removes the marker", () => {
    expect(check("busy")).toBe(true);
    fs.rmSync(markerFile);
    expect(check("busy")).toBe(false);
  });

  it("that was cancelled doesn't show, nor in the next turn", () => {
    expect(check("idle", Date.now() + 10_000)).toBe(false);
    expect(check("busy")).toBe(false);
  });

  it("that has just begun keeps its marker, and so does a session nobody runs", () => {
    expect(check("idle")).toBe(false);
    expect(check(undefined, Date.now() + 10_000)).toBe(false);
    expect(fs.existsSync(markerFile)).toBe(true);
  });
});

describe("a Codex chat's context", () => {
  const sessionId = randomUUID();

  it("is the last answer's share of the model's window", () => {
    expect(codexContextOfLine(tokenLine(50_000))).toEqual({ usedPercent: 25, tokens: 50_000 });
    for (const line of [tokenLine(50_000, null), tokenLine(50_000, 0), '{"token_count"', '{"payload":{"type":"token_count","info":null}}', "{}"]) {
      expect(codexContextOfLine(line)).toBeUndefined();
    }
  });

  it("is read again when the chat grows, and kept while long output hides it", async () => {
    const directory = path.join(homes().codex, "sessions", ...rolloutDayDirs(Date.now(), 1)[0].split("/"));
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `rollout-2026-01-01T00-00-00-${sessionId}.jsonl`);
    const contexts = new ContextReader(homes(), new TranscriptFiles(homes()));
    const read = async (text: string): Promise<number | undefined> => {
      fs.appendFileSync(file, `${text}\n`);
      await contexts.check([{ sessionId, ai: "codex" }]);
      return contexts.of(sessionId)?.usedPercent;
    };
    expect(await read("{}")).toBeUndefined();
    expect(await read(`${tokenLine(20_000)}\n${tokenLine(40_000)}`)).toBe(20);
    expect(await read("x".repeat(300 * 1024))).toBe(20);
    expect(await read(tokenLine(10_000))).toBe(5);
    await contexts.check([]);
    expect(contexts.of(sessionId)).toBeUndefined();
  });
});

describe("the phone's session list", () => {
  it("says how full a hosted Claude's context is, and that it compacts", async () => {
    const phone = await rig.pair();
    await rig.publish({});
    const socket = await phone.live();
    const { sessionId } = (await phone.startSession()).body as { sessionId: string };
    const sees = (isWanted: (session: PhoneSession) => boolean): Promise<unknown> =>
      socket.sees("sessions", ({ sessions }: { sessions: PhoneSession[] }) => sessions.some((session) => session.sessionId === sessionId && isWanted(session)));
    await sees(({ context, isCompacting }) => context === undefined && isCompacting === undefined);
    rig.writeClaudeLimits(sessionId, { api_ms: 1, measured_at: 1, context: { used_percentage: 18, tokens: 70002 } });
    await sees(({ context }) => context?.usedPercent === 18 && context.tokens === 70002);

    const { markerDir } = compactHookPaths(homes().claude);
    fs.mkdirSync(markerDir, { recursive: true });
    fs.mkdirSync(path.join(homes().claude, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(markerDir, sessionId), "");
    fs.writeFileSync(path.join(homes().claude, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId, status: "busy" }));
    await sees(({ isCompacting, state }) => isCompacting === true && state === "working");
  });
});
