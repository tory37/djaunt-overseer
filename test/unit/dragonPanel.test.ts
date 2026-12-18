import { describe, expect, it } from "vitest";
import type * as vscode from "vscode";
import { DragonPanelProvider } from "../../src/dragonPanel";
import type { LiveStatus } from "../../src/liveParse";
import type { SceneEventDirector } from "../../src/sceneEvents";
import { EventEmitter, FakeWebviewView, Uri } from "../fakes/vscode";

function djauntView() {
  const statusChanged = new EventEmitter<void>();
  const focusChanged = new EventEmitter<void>();
  let turnStatuses = new Map<string, LiveStatus>();
  let focusedSessionId: string | undefined;
  const provider = new DragonPanelProvider({
    extensionUri: Uri.file("/extension") as unknown as vscode.Uri,
    sceneEvents: { attach: () => undefined } as unknown as SceneEventDirector,
    liveMonitor: { turnStatuses: () => turnStatuses, onDidChange: statusChanged.event },
    sessionFocus: { focusedSessionId: () => focusedSessionId, onDidChange: focusChanged.event },
  });
  const view = new FakeWebviewView();
  provider.resolveWebviewView(view as unknown as vscode.WebviewView);
  return {
    view,
    setStatuses(entries: [string, LiveStatus][]) {
      turnStatuses = new Map(entries);
      statusChanged.fire();
    },
    focus(sessionId: string | undefined) {
      focusedSessionId = sessionId;
      focusChanged.fire();
    },
  };
}

describe("Djaunt working messages", () => {
  it("answers ready with whether an agent is working", () => {
    const { view } = djauntView();
    view.send({ type: "ready" });
    expect(view.last("working")).toEqual({ type: "working", isWorking: false });
  });

  it("posts on every status and focus change", () => {
    const { view, setStatuses, focus } = djauntView();
    setStatuses([["first", "busy"], ["second", "idle"]]);
    expect(view.last("working")).toEqual({ type: "working", isWorking: true });
    focus("second");
    expect(view.last("working")).toEqual({ type: "working", isWorking: false });
  });

  it("stops posting once the view is gone", () => {
    const { view, setStatuses } = djauntView();
    view.dispose();
    setStatuses([["first", "busy"]]);
    expect(view.last("working")).toBeUndefined();
  });
});
