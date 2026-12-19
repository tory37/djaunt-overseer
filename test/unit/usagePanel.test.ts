import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPanel } from "../../src/settingsPanel";
import { UsageReport } from "../../src/usageLimits";
import { UsagePanelProvider, USAGE_PANEL_VIEW_ID } from "../../src/usagePanel";
import { Disposable, EventEmitter, fake, FakeWebviewView, Uri, window } from "../fakes/vscode";

const extensionUri = new Uri("test://extension");

describe("UsagePanelProvider", () => {
  const changed = new EventEmitter<void>();
  const visibility = new EventEmitter<void>();
  const stopWatching = vi.fn();
  const watch = vi.fn(() => new Disposable(stopWatching));
  const refresh = vi.fn(async () => {});
  const report = vi.fn((): UsageReport | undefined => undefined);
  let provider: UsagePanelProvider;
  let view: FakeWebviewView;

  beforeEach(() => {
    fake.reset();
    vi.resetAllMocks();
    const monitor = { watch, refresh, onDidChange: changed.event, get usage() { return report(); } };
    provider = new UsagePanelProvider(extensionUri as never, monitor as never);
    view = new FakeWebviewView();
    view.onDidChangeVisibility = visibility.event;
  });

  afterEach(() => {
    provider.dispose();
    fake.reset();
  });

  it("posts loading, then the report, and replays it when the webview reloads", () => {
    provider.resolveWebviewView(view as never);
    expect(view.last("state")).toEqual({ type: "state", usage: undefined, refreshing: false });
    const usage: UsageReport = { readAtMs: 42, ais: [] };
    report.mockReturnValue(usage);
    changed.fire();
    expect(view.last("state")?.usage).toEqual(usage);
    view.send({ type: "ready" });
    expect(view.posted).toHaveLength(3);
    expect(view.last("state")?.usage).toEqual(usage);
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it("watches only while visible, even with repeated events and a refresh command while hidden", async () => {
    view.visible = false;
    provider.resolveWebviewView(view as never);
    expect(watch).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    view.visible = true;
    visibility.fire();
    visibility.fire();
    expect(watch).toHaveBeenCalledTimes(1);
    view.visible = false;
    visibility.fire();
    expect(stopWatching).toHaveBeenCalledTimes(1);
    report.mockClear();
    changed.fire();
    view.send({ type: "ready" });
    await provider.refresh();
    expect(refresh).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    view.visible = true;
    visibility.fire();
    expect(watch).toHaveBeenCalledTimes(2);
    view.dispose();
    visibility.fire();
    expect(stopWatching).toHaveBeenCalledTimes(2);
    expect(watch).toHaveBeenCalledTimes(2);
  });

  it("releases the old watch on replacement and the current watch on provider disposal", () => {
    provider.resolveWebviewView(view as never);
    provider.resolveWebviewView(new FakeWebviewView() as never);
    view.dispose();
    expect(stopWatching).toHaveBeenCalledTimes(1);
    provider.dispose();
    expect(stopWatching).toHaveBeenCalledTimes(2);
  });

  it("stops immediately when switched off and works without Mobile", async () => {
    fake.setSetting("overseer.mobile.enabled", false);
    fake.setSetting("overseer.views.usage", false);
    provider.resolveWebviewView(view as never);
    expect(watch).not.toHaveBeenCalled();
    fake.setSetting("overseer.views.usage", true);
    expect(watch).toHaveBeenCalledTimes(1);
    fake.setSetting("overseer.views.usage", false);
    expect(stopWatching).toHaveBeenCalledTimes(1);
    await provider.refresh();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("shows one refresh in progress and ignores another click until it finishes", async () => {
    provider.resolveWebviewView(view as never);
    const first = provider.refresh();
    expect(view.description).toBe("Refreshing…");
    expect(view.last("state")?.refreshing).toBe(true);
    await Promise.all([first, provider.refresh()]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(view.description).toBeUndefined();
    expect(view.last("state")?.refreshing).toBe(false);
    await provider.refresh();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("clears the title if a refresh finishes after collapse without reading again", async () => {
    provider.resolveWebviewView(view as never);
    const pending = provider.refresh();
    view.visible = false;
    visibility.fire();
    report.mockClear();
    await pending;
    expect(view.description).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
  });
});

describe("Usage view controls", () => {
  it("contributes Usage last, on by default, with a title refresh button", () => {
    const { contributes } = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"));
    expect(contributes.views.djauntOverseer.at(-1)).toEqual({
      type: "webview", id: USAGE_PANEL_VIEW_ID, name: "Usage", when: "config.overseer.views.usage",
    });
    expect(contributes.configuration.properties["overseer.views.usage"]).toMatchObject({ type: "boolean", default: true });
    expect(contributes.commands).toContainEqual(expect.objectContaining({ command: "overseer.refreshUsage", icon: "$(refresh)" }));
    expect(contributes.menus["view/title"]).toContainEqual(expect.objectContaining({
      command: "overseer.refreshUsage", when: "view == overseer.usage", group: expect.stringMatching(/^navigation/),
    }));
  });

  it("shows and saves the Usage switch in Overseer Settings", () => {
    const panel = Object.assign(new FakeWebviewView(), { onDidChangeViewState: new EventEmitter<void>().event });
    panel.visible = false;
    Object.assign(window, { createWebviewPanel: () => panel });
    try {
      SettingsPanel.show({
        extensionUri: extensionUri as never,
        statusConfig: { projects: () => [], prColorOverride: () => undefined } as never,
        mobileSwitch: { onDidChangeState: new EventEmitter<void>().event, cancelPairing: vi.fn() } as never,
        refreshProjects: async () => {},
      });
      expect(panel.webview.html).toContain('id="view-usage"');
      panel.send({ type: "ready" });
      expect(panel.last("state")?.state).toMatchObject({ visibleViews: { usage: true } });
      panel.send({ type: "setViewVisible", view: "usage", isVisible: false });
      panel.send({ type: "ready" });
      expect(panel.last("state")?.state).toMatchObject({ visibleViews: { usage: false } });
    } finally {
      panel.dispose();
      Reflect.deleteProperty(window, "createWebviewPanel");
      fake.reset();
    }
  });
});
