import { beforeEach, describe, expect, it } from "vitest";
import { CommsAlert, CommsModel } from "../../src/commsModel";
import { CommsMonitor } from "../../src/commsMonitor";
import { registerConnectNotifications } from "../../src/connectNotifications";
import { LiveSessionMonitor } from "../../src/liveSessions";
import { EventEmitter, fake } from "../fakes/vscode";
import { commsModel, MINUTE_MS, NOW_MS, send } from "./commsFixtures";

const BLOCKED_ALERT: CommsAlert = { key: "blocked:t1:1", kind: "BLOCKED", text: "t1 is blocked", conversationId: undefined, threadId: undefined };

function fakeCommsMonitor(model: CommsModel) {
  const changeEmitter = new EventEmitter<void>();
  const alertEmitter = new EventEmitter<CommsAlert>();
  const monitor = { model, onDidChange: changeEmitter.event, onAlert: alertEmitter.event };
  return { monitor: monitor as unknown as CommsMonitor, alertEmitter };
}

describe("registerConnectNotifications", () => {
  beforeEach(() => fake.reset());

  it("shows the status bar item and alerts while the Connect view is on, and neither while it is off", async () => {
    const { monitor, alertEmitter } = fakeCommsMonitor(commsModel({ sends: [send("sid-release", "p1", NOW_MS - MINUTE_MS)] }));
    registerConnectNotifications(monitor, {} as LiveSessionMonitor);
    const [statusBarItem] = fake.statusBarItems;
    expect(statusBarItem.isShown).toBe(true);
    alertEmitter.fire(BLOCKED_ALERT);
    await Promise.resolve();
    expect(fake.warned).toHaveLength(1);

    fake.setSetting("overseer.views.connect", false);
    expect(statusBarItem.isShown).toBe(false);
    alertEmitter.fire({ ...BLOCKED_ALERT, key: "blocked:t1:2" });
    await Promise.resolve();
    expect(fake.warned).toHaveLength(1);

    fake.setSetting("overseer.views.connect", true);
    expect(statusBarItem.isShown).toBe(true);
  });
});
