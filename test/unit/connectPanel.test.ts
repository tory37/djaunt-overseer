import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommsModel } from "../../src/commsModel";
import { CommsMonitor } from "../../src/commsMonitor";
import { ConnectPanelProvider } from "../../src/connectPanel";
import { ConnectViewState } from "../../src/connectView";
import { LiveSessionMonitor } from "../../src/liveSessions";
import { EventEmitter, FakeWebviewView, Uri } from "../fakes/vscode";
import { commsModel, NOW_MS, PEER, RELEASE } from "./commsFixtures";

const COMMS_HOOK_SETTINGS = {
  hooks: { PostToolUse: [{ matcher: "SendMessage", hooks: [{ type: "command", command: "sh '/home/.claude/overseer/comms-hook.sh'" }] }] },
};

describe("ConnectPanelProvider", () => {
  let claudeHome: string;
  let provider: ConnectPanelProvider;
  let view: FakeWebviewView;
  let commsChange: EventEmitter<void>;
  let liveChange: EventEmitter<void>;
  let model: CommsModel;

  beforeEach(() => {
    claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), "connect-panel-"));
    commsChange = new EventEmitter<void>();
    liveChange = new EventEmitter<void>();
    model = commsModel({});
    const commsMonitor = { get model() { return model; }, onDidChange: commsChange.event } as unknown as CommsMonitor;
    const liveMonitor = { all: () => [RELEASE, PEER], onDidChange: liveChange.event } as unknown as LiveSessionMonitor;
    provider = new ConnectPanelProvider(new Uri("/extension") as never, claudeHome, commsMonitor, liveMonitor, () => undefined);
    view = new FakeWebviewView();
    provider.resolveWebviewView(view as never);
  });
  afterEach(() => {
    provider.dispose();
    fs.rmSync(claudeHome, { recursive: true, force: true });
  });

  const statePosts = () => view.posted.filter((message) => message.type === "state");
  const lastState = () => view.last("state")?.state as ConnectViewState;

  it("posts only when the view state changes, and again after the webview reloads", () => {
    expect(statePosts()).toHaveLength(1);
    liveChange.fire();
    commsChange.fire();
    expect(statePosts()).toHaveLength(1);
    model = commsModel({ unreadableSendTimesMs: [NOW_MS] });
    commsChange.fire();
    expect(statePosts()).toHaveLength(2);
    view.send({ type: "ready" });
    expect(statePosts()).toHaveLength(3);
  });

  it("reads the hook state once and again only when told", () => {
    expect(lastState().showsInstallHook).toBe(true);
    fs.writeFileSync(path.join(claudeHome, "settings.json"), JSON.stringify(COMMS_HOOK_SETTINGS));
    liveChange.fire();
    expect(lastState().showsInstallHook).toBe(true);
    provider.refreshHookInstalled();
    expect(lastState().showsInstallHook).toBe(false);
  });
});
