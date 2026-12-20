import { describe, expect, it } from "vitest";
import { SessionGroup } from "../../src/grouping";
import { startTaskNameFor } from "../../src/hostStartTask";
import { previewRunState } from "../../src/sessionPreviewModel";
import { sidebarSnapshot } from "../../src/sidebarSnapshot";

function pendingOf(sessionId: string): { cwd: string; createdAtMs: number } | undefined {
  return sessionId === "asleep" ? { cwd: "/work", createdAtMs: 1 } : undefined;
}

function group(label: string, sessionIds: string[]): SessionGroup {
  const sessions = sessionIds.map((sessionId) => ({ sessionId, meta: undefined, label: `Title ${sessionId}`, pending: pendingOf(sessionId) }));
  return { ref: `user:${label}`, kind: "user", label, sessions };
}

describe("sidebarSnapshot", () => {
  it("lists groups in order, with each session's title, state and status", () => {
    const running = ["busy", "ready", "idle"];
    const snapshot = sidebarSnapshot([group("Work", ["busy", "ready"]), group("Home", ["idle", "asleep"]), group("Empty", [])], {
      isRunning: (sessionId) => running.includes(sessionId),
      isBusy: (sessionId) => sessionId === "busy",
      isReady: (sessionId) => sessionId === "ready" || sessionId === "asleep",
      statusName: (sessionId) => (sessionId === "idle" ? "Blocked" : undefined),
      cliName: (sessionId) => (sessionId === "busy" ? "codex" : "claude"),
    });
    expect(snapshot).toEqual({
      groups: [
        { title: "Work", sessionIds: ["busy", "ready"], groupId: "Work" },
        { title: "Home", sessionIds: ["idle", "asleep"], groupId: "Home" },
        { title: "Empty", sessionIds: [], groupId: "Empty" },
      ],
      sessions: [
        { sessionId: "busy", title: "Title busy", state: "working", cli: "codex" },
        { sessionId: "ready", title: "Title ready", state: "ready", cli: "claude" },
        { sessionId: "idle", title: "Title idle", state: "idle", cli: "claude", status: "Blocked" },
        { sessionId: "asleep", title: "Title asleep", state: "suspended", cli: "claude", folder: "/work" },
      ],
    });
  });
});

describe("a session the host runs without a tab", () => {
  it("is never shown as running in another terminal, or offered as a fork", () => {
    expect(previewRunState({ sessionId: "a", pid: 1 } as never, true)).toEqual({ stateLabel: "Running", resumeLabel: "Open", isElsewhere: false });
  });
});

describe("startTaskNameFor", () => {
  it("keeps a host in another folder away from the real login entry", () => {
    expect(startTaskNameFor("C:\\usual", "C:\\usual")).toBe("Overseer Mobile Host");
    expect(startTaskNameFor("C:\\test", "C:\\usual")).toMatch(/^Overseer Mobile Host [0-9a-f]{8}$/);
  });
});