import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_END_SENTINEL, replyWaitCommand } from "../../src/whereAreWe";

// The coordinator's Bash tool may run zsh or bash, so the command runs under both.
const SHELLS = ["zsh", "bash"].filter((shell) => spawnSync(shell, ["-c", "exit 0"]).status === 0);
const FAST_TIMING = { capSeconds: 1, pollSeconds: 0.2 };

let runDir: string;

beforeEach(() => {
  runDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer wait "));
});

afterEach(() => {
  fs.rmSync(runDir, { recursive: true, force: true });
});

function writeReply(fileName: string, text: string): string {
  const replyPath = path.join(runDir, fileName);
  fs.mkdirSync(path.dirname(replyPath), { recursive: true });
  fs.writeFileSync(replyPath, text);
  return replyPath;
}

function runWait(shell: string, replyPaths: string[]): { status: number | null; lines: string[] } {
  const result = spawnSync(shell, ["-c", replyWaitCommand(replyPaths, FAST_TIMING)], { encoding: "utf8", timeout: 10_000 });
  return { status: result.status, lines: result.stdout.trim().split("\n") };
}

describe.each(SHELLS)("replyWaitCommand under %s", (shell) => {
  it("finishes at once when every reply ends with the sentinel", () => {
    const replyPaths = [
      writeReply("a.md", `## Goal\nship it\n${REPLY_END_SENTINEL}\n`),
      writeReply("with space/b.md", `body\n${REPLY_END_SENTINEL}`),
      writeReply("c.md", `body\n${REPLY_END_SENTINEL}  \n\n\n`),
    ];
    const { status, lines } = runWait(shell, replyPaths);
    expect(status).toBe(0);
    expect(lines).toEqual(["ready=3/3", "done ready=3/3"]);
  });

  it("stops at the cap and lists the incomplete and missing replies", () => {
    const completePath = writeReply("a.md", `body\n${REPLY_END_SENTINEL}\n`);
    const incompletePath = writeReply("with space/b.md", "still writing\n");
    const sentinelNotLastPath = writeReply("c.md", `${REPLY_END_SENTINEL}\nmore\n`);
    const missingPath = path.join(runDir, "never written.md");
    const { status, lines } = runWait(shell, [completePath, incompletePath, sentinelNotLastPath, missingPath]);
    expect(status).toBe(1);
    expect(lines[0]).toBe("ready=1/4");
    expect(lines.slice(-4)).toEqual([
      "done ready=1/4",
      `incomplete: ${incompletePath}`,
      `incomplete: ${sentinelNotLastPath}`,
      `missing: ${missingPath}`,
    ]);
  });

  it("picks up a reply that completes while it waits", () => {
    const replyPath = path.join(runDir, "late.md");
    const writeLater = `sleep 0.3; printf 'body\\n${REPLY_END_SENTINEL}\\n' > '${replyPath}'`;
    const command = `(${writeLater}) & ${replyWaitCommand([replyPath], { capSeconds: 5, pollSeconds: 0.1 })}; wait`;
    const result = spawnSync(shell, ["-c", command], { encoding: "utf8", timeout: 10_000 });
    const lines = result.stdout.trim().split("\n");
    expect(lines[0]).toBe("ready=0/1");
    expect(lines.at(-1)).toBe("done ready=1/1");
  });
});
