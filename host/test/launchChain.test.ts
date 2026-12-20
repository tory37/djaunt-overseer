import { spawn } from "child_process";
import { describe, expect, it } from "vitest";
import { isProcessAlive } from "../../src/processTable";
import { EndedProgram, endPrograms, launchChainOf, ProcessRow, readProcesses } from "../src/launchChain";
import { waitUntil } from "./testTerminal";

const ENDED_PID = 10;
const ENDED = { pid: ENDED_PID, startedAtMs: 10, endedAtMs: 450 };

function row(pid: number, parentPid: number, name: string, createdAtMs = pid): ProcessRow {
  return { pid, parentPid, name, createdAtMs };
}

function launchChainPids(processes: ProcessRow[], ended: EndedProgram, cliName: string): number[] {
  return launchChainOf(processes, ended, cliName).map(({ pid }) => pid);
}

describe("launchChainOf", () => {
  it("lists the shells and the CLI left by a wrapper that ended, but nothing the CLI started", () => {
    const processes = [row(11, ENDED_PID, "bash.exe"), row(12, 11, "claude.exe"), row(13, 12, "Code.exe"), row(14, 12, "bash.exe"), row(15, 14, "node.exe")];
    expect(launchChainPids(processes, ENDED, "claude")).toEqual([11, 12]);
  });

  it("includes the program that a CLI's own launcher started", () => {
    const processes = [row(11, ENDED_PID, "bash.exe"), row(12, 11, "sh.exe"), row(13, 12, "node.exe"), row(14, 13, "codex.exe"), row(15, 13, "git.exe")];
    expect(launchChainPids(processes, ENDED, "codex")).toEqual([11, 12, 13, 14]);
  });

  it("leaves the children of a later process that got the same pid", () => {
    const reused = row(ENDED_PID, 1, "explorer.exe", 500);
    expect(launchChainPids([reused, row(600, ENDED_PID, "bash.exe"), row(601, 600, "claude.exe")], ENDED, "claude")).toEqual([]);
    expect(launchChainPids([reused, row(400, ENDED_PID, "bash.exe")], ENDED, "claude")).toEqual([400]);
  });

  it("leaves a program whose own parent had the same pid before or after", () => {
    const olderHost = row(700, ENDED_PID, "node.exe", 5);
    const newerProgram = row(701, ENDED_PID, "node.exe", 451);
    const unknownAge = row(702, ENDED_PID, "node.exe", 0);
    expect(launchChainPids([olderHost, newerProgram, unknownAge, row(11, ENDED_PID, "bash.exe")], ENDED, "claude")).toEqual([11]);
  });
});

describe.runIf(process.platform === "win32")("endPrograms", () => {
  it("ends the program that was listed, and leaves one that got its pid later", async () => {
    const program = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const pid = program.pid as number;
    try {
      const listed = (await readProcesses()).find((running) => running.pid === pid) as ProcessRow;
      await endPrograms([{ pid, createdAtMs: listed.createdAtMs - 1_000 }]);
      expect(isProcessAlive(pid)).toBe(true);
      await endPrograms([{ pid: 4_000_000, createdAtMs: 1 }, listed]);
      await waitUntil(() => !isProcessAlive(pid), "the program to end");
    } finally {
      program.kill();
    }
  }, 30_000);
});
