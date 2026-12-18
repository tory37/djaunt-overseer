import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { CodexSessionScanner } from "../../src/codexSessions";
import { LiveSession } from "../../src/liveParse";
import { LiveSessionMonitor } from "../../src/liveSessions";

const CODEX_ID = "01a286cb-7454-7061-a506-da49d62d2de1";
const MISSING_HOME = path.join(os.tmpdir(), "overseer-missing-home");

function codexSession(): LiveSession {
  return {
    sessionId: CODEX_ID,
    agentId: undefined,
    pid: undefined,
    kind: "codex",
    status: "idle",
    isWaitingWithBackgroundShell: false,
    hasBackgroundShell: false,
    name: undefined,
    cwd: "/repo",
    processCount: 1,
  };
}

function fakeScanner(): CodexSessionScanner {
  return { scan: async () => [codexSession()] } as unknown as CodexSessionScanner;
}

const silentLog = { appendLine: () => undefined } as unknown as vscode.OutputChannel;

describe("LiveSessionMonitor", () => {
  const monitors: LiveSessionMonitor[] = [];
  afterEach(() => monitors.splice(0).forEach((monitor) => monitor.dispose()));

  function monitorWith(runClaudeAgents: () => Promise<string>): LiveSessionMonitor {
    const monitor = new LiveSessionMonitor(MISSING_HOME, MISSING_HOME, silentLog, runClaudeAgents, fakeScanner());
    monitors.push(monitor);
    return monitor;
  }

  it("still shows Codex sessions when the claude CLI fails", async () => {
    const monitor = monitorWith(async () => {
      throw new Error("claude not found");
    });

    const liveSessions = await monitor.refresh();

    expect([...liveSessions.keys()]).toEqual([CODEX_ID]);
  });

  it("rescans Codex without running the claude CLI and keeps the Claude sessions", async () => {
    let claudeRunCount = 0;
    const monitor = monitorWith(async () => {
      claudeRunCount++;
      return JSON.stringify([{ sessionId: "claude-1", pid: 42, kind: "interactive", status: "idle" }]);
    });
    await monitor.refresh();

    const liveSessions = await monitor.refreshCodex();

    expect(claudeRunCount).toBe(1);
    expect([...liveSessions.keys()].sort()).toEqual([CODEX_ID, "claude-1"].sort());
  });
});
