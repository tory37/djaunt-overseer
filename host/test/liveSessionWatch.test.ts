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

async function currentIdOf(launch: Pick<HostedSession, "startedAtMs" | "answeredAtMs">): Promise<string> {
  const hosted = { sessionId: LAUNCH_ID, launchId: LAUNCH_ID, cli: "codex", cwd: FOLDER, pid: process.pid, clientPids: [], cols: 80, rows: 24, ...launch };
  const watch = new LiveSessionWatch({ claude: path.join(home, ".claude"), codex: path.join(home, ".codex"), agy: path.join(home, ".agy") }, () => [hosted]);
  await watch.check();
  return watch.currentIdOf(hosted);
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
});
