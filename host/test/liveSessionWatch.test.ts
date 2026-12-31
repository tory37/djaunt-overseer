import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rolloutDayDirs } from "../../src/codexRollout";
import { LiveSessionWatch } from "../src/liveSessionWatch";
import { HostedSession } from "../src/protocol";

const MINUTE_MS = 60_000;
const LAUNCH_ID = "codex-launch-0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e60";
const FOLDER = "D:\\projects\\recipes";
let home: string;

beforeEach(() => (home = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-watch-"))));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function writeCodexChat(startedAtMs: number): string {
  const hexTime = startedAtMs.toString(16).padStart(12, "0");
  const id = `${hexTime.slice(0, 8)}-${hexTime.slice(8)}-7a1b-8a1b-0a1b2c3d4e5f`;
  const directory = path.join(home, ".codex", "sessions", ...rolloutDayDirs(Date.now(), 1)[0].split("/"));
  fs.mkdirSync(directory, { recursive: true });
  const record = { timestamp: new Date().toISOString(), type: "session_meta", payload: { id, cwd: FOLDER, originator: "codex-tui" } };
  fs.writeFileSync(path.join(directory, `rollout-${id}.jsonl`), `${JSON.stringify(record)}\n`);
  return id;
}

type LaunchFacts = Pick<HostedSession, "startedAtMs" | "answeredAtMs" | "trustAskedAtMs" | "isStarting">;

async function watchOf(...launches: LaunchFacts[]): Promise<{ watch: LiveSessionWatch; hosted: HostedSession[] }> {
  const program = { cli: "codex", cwd: FOLDER, pid: process.pid, clientPids: [], cols: 80, rows: 24 };
  const hosted = launches.map((launch, index) => {
    const launchId = `${LAUNCH_ID.slice(0, -1)}${index}`;
    return { sessionId: launchId, launchId, ...program, ...launch };
  });
  const watch = new LiveSessionWatch({ claude: path.join(home, ".claude"), codex: path.join(home, ".codex"), agy: path.join(home, ".agy") }, () => hosted);
  await watch.check();
  return { watch, hosted };
}

async function currentIdOf(launch: LaunchFacts): Promise<string> {
  const { watch, hosted } = await watchOf(launch);
  return watch.currentIdOf(hosted[0]);
}

describe("a hosted Codex launch and its chat", () => {
  it("are tied together when the launch waited 22 minutes for an answer first", async () => {
    const answeredAtMs = Date.now() - 5_000;
    const chatId = writeCodexChat(answeredAtMs + 1_000);
    expect(await currentIdOf({ startedAtMs: answeredAtMs - 22 * MINUTE_MS, answeredAtMs: [answeredAtMs] })).toBe(chatId);
  });

  it("stay apart when the chat began while the launch still waited", async () => {
    writeCodexChat(Date.now() - 5_000);
    expect(await currentIdOf({ startedAtMs: Date.now() - 5 * MINUTE_MS, answeredAtMs: [] })).toBe(LAUNCH_ID);
  });

  it("stay apart when the chat began elsewhere while the launch asked about its folder", async () => {
    const startedAtMs = Date.now() - 20_000;
    writeCodexChat(startedAtMs + 5_000);
    const { watch, hosted } = await watchOf({ startedAtMs, answeredAtMs: [], trustAskedAtMs: startedAtMs + 1_000 });
    expect(watch.currentIdOf(hosted[0])).toBe(hosted[0].launchId);
    expect(watch.mayHaveChat(hosted[0])).toBe(false);
  });

  it("may belong together while two launches could have started the one chat", async () => {
    const startedAtMs = Date.now() - 20_000;
    writeCodexChat(startedAtMs + 5_000);
    const { watch, hosted } = await watchOf({ startedAtMs, answeredAtMs: [] }, { startedAtMs: startedAtMs + 3_000, answeredAtMs: [] });
    expect(hosted.map((launch) => watch.currentIdOf(launch))).toEqual(hosted.map(({ launchId }) => launchId));
    expect(hosted.map((launch) => watch.mayHaveChat(launch))).toEqual([true, true]);
  });
});
