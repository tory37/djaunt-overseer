import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAIN_FOLDERS_SETTING } from "../../src/mainFolders";
import { SettingsPanel } from "../../src/settingsPanel";
import { ConfigurationTarget, EventEmitter, fake, FakeWebviewView, Uri, window, workspace } from "../fakes/vscode";

describe("Mobile project folders", () => {
  let panel: FakeWebviewView;
  const showOpenDialog = vi.fn(async (): Promise<Uri[] | undefined> => undefined);
  const configuration = workspace.getConfiguration();
  const update = vi.fn(configuration.update);
  const mobileSwitch = {
    isEnabled: true,
    onDidChangeState: new EventEmitter<void>().event,
    readOverview: async () => ({ state: { kind: "off", sessionCount: 0 } }),
    cancelPairing: vi.fn(),
  };

  beforeEach(() => {
    fake.reset();
    mobileSwitch.isEnabled = true;
    fake.setSetting(MAIN_FOLDERS_SETTING, ["D:\\Code"]);
    vi.spyOn(workspace, "getConfiguration").mockReturnValue({ ...configuration, update });
    panel = Object.assign(new FakeWebviewView(), { onDidChangeViewState: new EventEmitter<void>().event });
    Object.assign(window, { createWebviewPanel: () => panel, showOpenDialog });
    SettingsPanel.show({
      extensionUri: new Uri("test://extension") as never,
      statusConfig: { projects: () => [], prColorOverride: () => undefined } as never,
      mobileSwitch: mobileSwitch as never,
      refreshProjects: async () => {},
    }, "mobile");
  });

  afterEach(() => {
    panel.dispose();
    Reflect.deleteProperty(window, "createWebviewPanel");
    Reflect.deleteProperty(window, "showOpenDialog");
    vi.restoreAllMocks();
    vi.clearAllMocks();
    fake.reset();
  });

  it("adds a single picked folder and removes only the requested folder", async () => {
    expect(panel.webview.html).toContain('id="add-main-folder"');
    panel.send({ type: "ready" });
    expect(panel.last("state")?.state).toMatchObject({ mainFolders: ["D:\\Code"] });
    const folder = "C:\\Art & Games";
    showOpenDialog.mockResolvedValueOnce([Uri.file(folder)]);
    panel.send({ type: "addMainFolder", folder: "C:\\Ignored" });
    await Promise.resolve();
    expect(showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({
      canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
    }));
    expect(update).toHaveBeenCalledWith(MAIN_FOLDERS_SETTING, ["D:\\Code", folder], ConfigurationTarget.Global);
    panel.send({ type: "ready" });
    expect(panel.last("state")?.state).toMatchObject({ mainFolders: ["D:\\Code", folder] });
    panel.send({ type: "removeMainFolder", folder: "D:\\Code" });
    expect(update).toHaveBeenLastCalledWith(MAIN_FOLDERS_SETTING, [folder], ConfigurationTarget.Global);
  });

  it("ignores cancellation, duplicate Windows paths and a stale removal", async () => {
    showOpenDialog.mockResolvedValueOnce(undefined).mockResolvedValueOnce([Uri.file("d:/CODE/")]);
    panel.send({ type: "addMainFolder" });
    panel.send({ type: "addMainFolder" });
    panel.send({ type: "removeMainFolder", folder: "C:\\Other" });
    await Promise.resolve();
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps folder controls off when the host switch is off", async () => {
    mobileSwitch.isEnabled = false;
    panel.send({ type: "ready" });
    await Promise.resolve();
    expect(panel.last("mobileState")?.isEnabled).toBe(false);
    panel.send({ type: "addMainFolder" });
    panel.send({ type: "removeMainFolder", folder: "D:\\Code" });
    expect(showOpenDialog).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
