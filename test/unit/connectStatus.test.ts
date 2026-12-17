import { describe, expect, it } from "vitest";
import { CommsAlert } from "../../src/commsModel";
import { alertNotification, connectStatusBar, escapeNotificationText, linkTooltip, OPEN_CONVERSATION_ACTION, STOP_ACTION } from "../../src/connectStatus";
import { sessionActivityDecoration } from "../../src/sessionActivityDecoration";
import { commsModel, message, MINUTE_MS, NOW_MS, send, thread } from "./commsFixtures";

function alert(kind: CommsAlert["kind"], changes: Partial<CommsAlert> = {}): CommsAlert {
  return { key: kind, kind, text: "token-shape is blocked", conversationId: "a|b", threadId: "token-shape", ...changes };
}

describe("connectStatusBar", () => {
  it("is hidden with no active conversations", () => {
    expect(connectStatusBar(commsModel({})).isVisible).toBe(false);
  });

  it("counts active conversations and lists the pairs", () => {
    const status = connectStatusBar(commsModel({ sends: [send("sid-release", "p1", NOW_MS - MINUTE_MS)] }));
    expect(status).toEqual({
      isVisible: true,
      text: "$(link) 1",
      tooltip: "1 active conversation. Click to open Connect.\nrelease ↔ p1 (MESSAGE)",
      isWarning: false,
    });
  });

  it("warns on a blocked thread or a mode mismatch", () => {
    const blocked = commsModel({ threads: [thread("t1", "BLOCKED", NOW_MS, [message(1, "release", "p1", "BLOCKED", NOW_MS)])] });
    expect(connectStatusBar(blocked).isWarning).toBe(true);
    const mismatch = commsModel({
      sends: [
        send("sid-release", "p1", NOW_MS - 2 * MINUTE_MS, { fromPermissionMode: "auto" }),
        send("sid-p1", "release", NOW_MS - MINUTE_MS, { fromPermissionMode: "default" }),
      ],
    });
    expect(connectStatusBar(mismatch)).toMatchObject({ isWarning: true, tooltip: expect.stringContaining("mode mismatch") });
  });
});

describe("alertNotification", () => {
  it("warns on BLOCKED with Open and Stop", () => {
    expect(alertNotification(alert("BLOCKED"))).toMatchObject({ severity: "warning", actions: [OPEN_CONVERSATION_ACTION, STOP_ACTION] });
  });

  it("informs on SILENT with Open and Stop, and on DONE with Open only", () => {
    expect(alertNotification(alert("SILENT"))).toMatchObject({ severity: "info", actions: [OPEN_CONVERSATION_ACTION, STOP_ACTION] });
    expect(alertNotification(alert("DONE"))).toMatchObject({ severity: "info", actions: [OPEN_CONVERSATION_ACTION] });
  });

  it("explains a mode mismatch holds messages for approval in the receiving session", () => {
    const notification = alertNotification(alert("MODE_MISMATCH", { text: "a and b run in different permission modes, so messages may be held" }));
    expect(notification.severity).toBe("warning");
    expect(notification.message).toContain("messages may be held for approval in the receiving session");
  });

  it("escapes markdown link syntax in agent-written text", () => {
    const notification = alertNotification(alert("BLOCKED", { text: "[click](command:workbench.action.reloadWindow) is blocked" }));
    expect(notification.message).toBe("Overseer: \\[click\\]\\(command:workbench.action.reloadWindow\\) is blocked. A person must act.");
  });

  it("leaves out actions it has no target for", () => {
    expect(alertNotification(alert("BLOCKED", { conversationId: undefined, threadId: undefined })).actions).toEqual([]);
  });
});

describe("link decoration", () => {
  const baseInputs = {
    isReady: false,
    tasks: [],
    hasBackgroundShell: false,
    statusBadge: undefined,
    statusText: undefined,
    statusColorId: undefined,
    nowMs: NOW_MS,
  };

  it("names the peers in the tooltip", () => {
    expect(linkTooltip(["p1", "web-work"])).toBe("talking to p1, web-work");
    expect(linkTooltip([])).toBeUndefined();
  });

  it("puts the link badge on a linked row with no status badge", () => {
    expect(sessionActivityDecoration({ ...baseInputs, linkedPeerNames: ["p1"] })).toEqual({
      badge: "↔",
      tooltip: "talking to p1",
      colorId: undefined,
    });
  });

  it("keeps the user's status badge and adds the peers to the tooltip", () => {
    const decoration = sessionActivityDecoration({ ...baseInputs, statusBadge: "B", statusText: "Blocked", linkedPeerNames: ["p1"] });
    expect(decoration).toMatchObject({ badge: "B", tooltip: "Blocked · talking to p1" });
  });
});

describe("escapeNotificationText", () => {
  it("escapes brackets, parentheses, and backslashes, and leaves other text alone", () => {
    expect(escapeNotificationText("a\\b [c](d) e-f")).toBe("a\\\\b \\[c\\]\\(d\\) e-f");
  });
});
