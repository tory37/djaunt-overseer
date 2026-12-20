import { ChildProcess, execFileSync, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { endClaudeProcess } from "../../src/endClaudeProcess";
import { isProcessAlive } from "../../src/processTable";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const isWindows = process.platform === "win32";

describe("endClaudeProcess", () => {
  let claudeHome: string;
  let program: ChildProcess;
  let pid: number;

  beforeEach(() => {
    claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-end-"));
    fs.mkdirSync(path.join(claudeHome, "sessions"));
    program = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
    pid = program.pid!;
  });

  afterEach(() => {
    program.kill();
    fs.rmSync(claudeHome, { recursive: true, force: true });
  });

  function startOfProgram(): string {
    const script = `[Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToFileTimeUtc()`;
    return isWindows ? String(execFileSync("powershell.exe", ["-NoProfile", "-Command", script])).trim() : "any";
  }

  function writeLiveFile(sessionId: string, procStart: string | undefined): void {
    fs.writeFileSync(path.join(claudeHome, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId, procStart }));
  }

  it("ends the process that the session's file names", async () => {
    writeLiveFile(SESSION_ID, startOfProgram());
    const exit = new Promise((resolve) => program.once("exit", resolve));
    expect(await endClaudeProcess(claudeHome, pid, SESSION_ID)).toBe("ended");
    await exit;
  }, 30_000);

  it.runIf(isWindows)("leaves a later program with the same pid alone", async () => {
    writeLiveFile(SESSION_ID, String(BigInt(startOfProgram()) - 1n));
    expect(await endClaudeProcess(claudeHome, pid, SESSION_ID)).toBe("gone");
    expect(isProcessAlive(pid)).toBe(true);
  }, 30_000);

  it("ends nothing that it can't prove to be the session", async () => {
    expect(await endClaudeProcess(claudeHome, pid, SESSION_ID)).toBe("unproven");
    writeLiveFile("99999999-2222-4333-8444-555555555555", startOfProgram());
    expect(await endClaudeProcess(claudeHome, pid, SESSION_ID)).toBe("unproven");
    expect(isProcessAlive(pid)).toBe(true);
  }, 30_000);

  it.runIf(isWindows)("ends nothing without a start time it can compare", async () => {
    writeLiveFile(SESSION_ID, undefined);
    expect(await endClaudeProcess(claudeHome, pid, SESSION_ID)).toBe("unproven");
    writeLiveFile(SESSION_ID, "0; Stop-Process -Id 1");
    expect(await endClaudeProcess(claudeHome, pid, SESSION_ID)).toBe("unproven");
    expect(isProcessAlive(pid)).toBe(true);
  }, 30_000);
});
