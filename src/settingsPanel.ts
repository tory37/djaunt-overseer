import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { ANALYZER_GATE_CONFIG_KEYS, AnalyzerGateSettings } from "./analyzerGates";
import { comicSettingsCss } from "./comicWebviewStyles";
import { MAIN_FOLDERS_SETTING, readMainFolders } from "./mainFolders";
import { mobileStateText } from "./mobileState";
import { MobileSwitch } from "./mobileSwitch";
import { PR_STATUS_KEYS, PrStatusKey, statusGlyph, ticketStatus } from "./linkStatus";
import {
  customSessionColor,
  isCodiconName,
  SESSION_ICON_SPECS,
  SessionIconState,
  sessionIconName,
  sessionIconSpec,
  withSessionColor,
} from "./sessionIcons";
import { readAnalyzerGateSettings } from "./sessionAnalyzer";
import { configuredStatuses, saveStatuses } from "./sessionStatusView";
import { DEFAULT_SESSION_STATUSES, parseSessionStatuses, SessionStatus, STATUS_COLORS, statusColorId } from "./sessionStatuses";
import { jiraStatusColorId } from "./jira";
import { prColorId, StatusConfig, themeColorVariable } from "./statusConfig";
import { statusGlyphMarkup } from "./statusIcons";
import { activeEditorColumn } from "./terminals";

export type SettingsSection = "sessions" | "statuses" | "jira" | "github" | "analyzer" | "mobile" | "general";

export interface SettingsPanelDependencies {
  extensionUri: vscode.Uri;
  statusConfig: StatusConfig;
  refreshProjects: () => Promise<void>;
  mobileSwitch: MobileSwitch;
}

interface StatusRow {
  name: string;
  customColor: string | undefined;
  colorVariable: string;
  glyph: string;
}

interface SessionIconRow {
  state: SessionIconState;
  label: string;
  icon: string;
  defaultIcon: string;
  customColor: string | undefined;
  colorVariable: string;
}

interface LinkSettings {
  "jira.enabled": boolean;
  "github.enabled": boolean;
  "artifacts.enabled": boolean;
  "commits.enabled": boolean;
  "prs.openOnly": boolean;
  liveStatus: boolean;
}

const OVERSEER_VIEWS = ["sessions", "terminals", "repos", "usage"] as const;
type OverseerView = typeof OVERSEER_VIEWS[number];

interface PanelState {
  mainFolders: string[];
  sessionIcons: SessionIconRow[];
  linkSettings: LinkSettings;
  visibleViews: Record<OverseerView, boolean>;
  sessionStatuses: SessionStatus[];
  statusColors: Array<{ name: string; colorVariable: string }>;
  projects: Array<{ key: string; isEnabled: boolean; statuses: StatusRow[] }>;
  prStatuses: StatusRow[];
  analyzerSettings: AnalyzerGateSettings;
}

type PanelMessage =
  | { type: "ready" }
  | { type: "setLinkSetting"; settingKey: keyof LinkSettings; value: boolean }
  | { type: "setViewVisible"; view: OverseerView; isVisible: boolean }
  | { type: "setAnalyzerSetting"; settingName: keyof AnalyzerGateSettings; value: unknown }
  | { type: "setMobileEnabled"; isEnabled: boolean }
  | { type: "addMainFolder" }
  | { type: "removeMainFolder"; folder: string }
  | { type: "removeMobile" }
  | { type: "pairPhone" }
  | { type: "copyPairingLink" }
  | { type: "cancelPairing" }
  | { type: "revokePhone"; phoneId: string }
  | { type: "setSessionStatuses"; statuses: unknown }
  | { type: "resetSessionStatuses" }
  | { type: "setSessionIcon"; state: SessionIconState; iconName: string }
  | { type: "setSessionColor"; state: SessionIconState; color: string | undefined }
  | { type: "setProjectEnabled"; projectKey: string; isEnabled: boolean }
  | { type: "setJiraColor"; projectKey: string; statusName: string; color: string }
  | { type: "setPrColor"; statusKey: PrStatusKey; color: string }
  | { type: "resetJiraColors" }
  | { type: "resetPrColors" }
  | { type: "refreshProjects" }
  | { type: "openAllSettings" }
  | { type: "openIconReference" };

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const LINK_SETTING_KEYS: Array<keyof LinkSettings> = [
  "jira.enabled",
  "github.enabled",
  "artifacts.enabled",
  "commits.enabled",
  "prs.openOnly",
  "liveStatus",
];
const CODICON_REFERENCE_URL = "https://microsoft.github.io/vscode-codicons/dist/codicon.html";
const EXTENSION_SETTINGS_QUERY = "@ext:djaunt.djaunt-overseer";
const MOBILE_STATE_REFRESH_MS = 5_000;

// One panel per window; a second open command brings the first one forward at the asked section.
export class SettingsPanel {
  private static openPanel: SettingsPanel | undefined;
  private pendingSection: SettingsSection | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  static show(dependencies: SettingsPanelDependencies, section?: SettingsSection): void {
    if (SettingsPanel.openPanel !== undefined) {
      SettingsPanel.openPanel.panel.reveal();
      SettingsPanel.openPanel.revealSection(section);
      return;
    }
    const mediaRoot = vscode.Uri.joinPath(dependencies.extensionUri, "media");
    const panel = vscode.window.createWebviewPanel("overseer.settings", "Overseer Settings", activeEditorColumn(), {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [mediaRoot],
    });
    SettingsPanel.openPanel = new SettingsPanel(panel, dependencies, section);
  }

  static notifyConfigChanged(): void {
    SettingsPanel.openPanel?.postState();
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly dependencies: SettingsPanelDependencies,
    initialSection: SettingsSection | undefined,
  ) {
    this.pendingSection = initialSection;
    const mediaRoot = vscode.Uri.joinPath(dependencies.extensionUri, "media");
    const codiconStylesheet = panel.webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "codicons", "codicon.css"));
    const comicCss = comicSettingsCss(panel.webview.asWebviewUri(mediaRoot).toString());
    panel.webview.html = panelHtml(crypto.randomBytes(16).toString("base64"), panel.webview.cspSource, codiconStylesheet.toString(), comicCss);
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: PanelMessage) => void this.receive(message)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("overseer") || event.affectsConfiguration("workbench.colorCustomizations")) {
          this.postState();
        }
      }),
      dependencies.mobileSwitch.onDidChangeState(() => void this.postMobileState()),
      panel.onDidChangeViewState(() => void this.postMobileState()),
    );
    const mobileStateTimer = setInterval(() => void this.postMobileState(), MOBILE_STATE_REFRESH_MS);
    panel.onDidDispose(() => {
      clearInterval(mobileStateTimer);
      SettingsPanel.openPanel = undefined;
      void dependencies.mobileSwitch.cancelPairing();
      this.disposables.forEach((disposable) => disposable.dispose());
    });
  }

  private revealSection(section: SettingsSection | undefined): void {
    if (section !== undefined) {
      void this.panel.webview.postMessage({ type: "reveal", section });
    }
  }

  private postState(): void {
    void this.panel.webview.postMessage({ type: "state", state: this.panelState() });
    void this.postMobileState();
  }

  private async postMobileState(): Promise<void> {
    if (!this.panel.visible) {
      return;
    }
    const { mobileSwitch } = this.dependencies;
    const { state, phones, pairing } = await mobileSwitch.readOverview();
    if (SettingsPanel.openPanel === this) {
      void this.panel.webview.postMessage({
        type: "mobileState",
        isEnabled: mobileSwitch.isEnabled,
        stateText: mobileStateText(state),
        phones,
        pairing,
      });
    }
  }

  private panelState(): PanelState {
    const { statusConfig } = this.dependencies;
    const iconConfig = vscode.workspace.getConfiguration("overseer.sessionIcons");
    const colorCustomizations = readColorCustomizations();
    const sessionIcons = SESSION_ICON_SPECS.map((spec) => ({
      state: spec.state,
      label: spec.label,
      icon: sessionIconName(spec.state, iconConfig.get<string>(spec.state)),
      defaultIcon: spec.defaultIcon,
      customColor: customSessionColor(colorCustomizations, spec.colorId),
      colorVariable: `--vscode-${spec.colorId.replace(/\./g, "-")}`,
    }));
    const linksConfig = vscode.workspace.getConfiguration("overseer.links");
    const linkSettings: LinkSettings = {
      "jira.enabled": linksConfig.get<boolean>("jira.enabled", true),
      "github.enabled": linksConfig.get<boolean>("github.enabled", true),
      "artifacts.enabled": linksConfig.get<boolean>("artifacts.enabled", true),
      "commits.enabled": linksConfig.get<boolean>("commits.enabled", false),
      "prs.openOnly": linksConfig.get<boolean>("prs.openOnly", true),
      liveStatus: linksConfig.get<boolean>("liveStatus", true),
    };
    const projects = statusConfig.projects().map((project) => ({
      key: project.key,
      isEnabled: project.isEnabled,
      statuses: project.statuses.map((statusName) => ({
        name: statusName,
        customColor: statusConfig.jiraColorOverride(project.key, statusName),
        colorVariable: themeColorVariable(jiraStatusColorId(statusName)),
        glyph: statusGlyphMarkup(statusGlyph("ticket", ticketStatus(statusName))),
      })),
    }));
    const prStatuses = PR_STATUS_KEYS.map((statusKey) => ({
      name: statusKey,
      customColor: statusConfig.prColorOverride(statusKey),
      colorVariable: themeColorVariable(prColorId(statusKey)),
      glyph: statusGlyphMarkup(statusGlyph("pr", { text: statusKey, colorKey: statusKey })),
    }));
    const viewsConfig = vscode.workspace.getConfiguration("overseer.views");
    const visibleViews = Object.fromEntries(
      OVERSEER_VIEWS.map((view) => [view, viewsConfig.get<boolean>(view, true)]),
    ) as Record<OverseerView, boolean>;
    const statusColors = STATUS_COLORS.map((color) => ({ name: color, colorVariable: themeColorVariable(statusColorId(color)) }));
    return {
      mainFolders: readMainFolders(),
      sessionIcons,
      linkSettings,
      visibleViews,
      sessionStatuses: configuredStatuses(),
      statusColors,
      projects,
      prStatuses,
      analyzerSettings: readAnalyzerGateSettings(),
    };
  }

  private async receive(message: PanelMessage): Promise<void> {
    const { statusConfig } = this.dependencies;
    switch (message.type) {
      case "ready":
        this.postState();
        this.revealSection(this.pendingSection);
        this.pendingSection = undefined;
        return;
      case "setLinkSetting":
        await updateLinkSetting(message.settingKey, message.value);
        return;
      case "setViewVisible":
        if (OVERSEER_VIEWS.includes(message.view) && typeof message.isVisible === "boolean") {
          await vscode.workspace
            .getConfiguration("overseer.views")
            .update(message.view, message.isVisible, vscode.ConfigurationTarget.Global);
        }
        return;
      case "setAnalyzerSetting":
        await updateAnalyzerSetting(message.settingName, message.value);
        return;
      case "setMobileEnabled":
        if (typeof message.isEnabled === "boolean") {
          await this.dependencies.mobileSwitch.setEnabled(message.isEnabled);
        }
        return;
      case "addMainFolder":
        if (this.dependencies.mobileSwitch.isEnabled) {
          await addMainFolder();
        }
        return;
      case "removeMainFolder": {
        const folders = readMainFolders();
        if (this.dependencies.mobileSwitch.isEnabled && folders.includes(message.folder)) {
          await saveMainFolders(folders.filter((folder) => folder !== message.folder));
        }
        return;
      }
      case "removeMobile":
        await this.dependencies.mobileSwitch.remove();
        return;
      case "pairPhone":
        await this.dependencies.mobileSwitch.pairPhone();
        return;
      case "copyPairingLink":
        await this.dependencies.mobileSwitch.copyPairingLink();
        return;
      case "cancelPairing":
        await this.dependencies.mobileSwitch.cancelPairing();
        return;
      case "revokePhone":
        if (typeof message.phoneId === "string") {
          await this.dependencies.mobileSwitch.revokePhone(message.phoneId);
        }
        return;
      case "setSessionStatuses":
        await saveStatuses(parseSessionStatuses(message.statuses));
        return;
      case "resetSessionStatuses":
        await saveStatuses(DEFAULT_SESSION_STATUSES);
        return;
      case "setSessionIcon":
        await updateSessionIcon(message.state, message.iconName);
        return;
      case "setSessionColor":
        await updateSessionColor(message.state, message.color);
        return;
      case "setProjectEnabled":
        await statusConfig.setProjectEnabled(message.projectKey, message.isEnabled);
        return;
      case "setJiraColor":
        if (HEX_COLOR_PATTERN.test(message.color)) {
          await statusConfig.setJiraColor(message.projectKey, message.statusName, message.color);
        }
        return;
      case "setPrColor":
        if (HEX_COLOR_PATTERN.test(message.color) && PR_STATUS_KEYS.includes(message.statusKey)) {
          await statusConfig.setPrColor(message.statusKey, message.color);
        }
        return;
      case "resetJiraColors":
        await statusConfig.resetJiraColors();
        return;
      case "resetPrColors":
        await statusConfig.resetPrColors();
        return;
      case "refreshProjects":
        await this.dependencies.refreshProjects();
        this.postState();
        return;
      case "openAllSettings":
        await vscode.commands.executeCommand("workbench.action.openSettings", EXTENSION_SETTINGS_QUERY);
        return;
      case "openIconReference":
        await vscode.env.openExternal(vscode.Uri.parse(CODICON_REFERENCE_URL));
        return;
    }
  }
}

function readColorCustomizations(): Record<string, unknown> | undefined {
  return vscode.workspace.getConfiguration("workbench").get<Record<string, unknown>>("colorCustomizations");
}

async function addMainFolder(): Promise<void> {
  const selection = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: "Add folder",
  });
  const folder = selection?.[0]?.fsPath;
  if (!folder) {
    return;
  }
  const folders = readMainFolders();
  if (!folders.some((existing) => path.win32.relative(existing, folder) === "")) {
    await saveMainFolders([...folders, folder]);
  }
}

async function saveMainFolders(folders: string[]): Promise<void> {
  await vscode.workspace.getConfiguration("overseer").update(MAIN_FOLDERS_SETTING, folders, vscode.ConfigurationTarget.Global);
}

async function updateLinkSetting(settingKey: keyof LinkSettings, value: boolean): Promise<void> {
  if (LINK_SETTING_KEYS.includes(settingKey) && typeof value === "boolean") {
    await vscode.workspace.getConfiguration("overseer.links").update(settingKey, value, vscode.ConfigurationTarget.Global);
  }
}

async function updateAnalyzerSetting(settingName: keyof AnalyzerGateSettings, value: unknown): Promise<void> {
  if (!Object.hasOwn(ANALYZER_GATE_CONFIG_KEYS, settingName)) {
    return;
  }
  const isValidValue =
    settingName === "isAutoEnabled" ? typeof value === "boolean" : typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (isValidValue) {
    await vscode.workspace
      .getConfiguration("overseer.analyzer")
      .update(ANALYZER_GATE_CONFIG_KEYS[settingName], value, vscode.ConfigurationTarget.Global);
  }
}

// The default icon clears the setting, so a later change to the default still reaches this user.
async function updateSessionIcon(state: SessionIconState, iconName: string): Promise<void> {
  const trimmedName = iconName.trim();
  const isDefaultIcon = trimmedName === "" || trimmedName === sessionIconSpec(state).defaultIcon;
  if (!isDefaultIcon && !isCodiconName(trimmedName)) {
    return;
  }
  await vscode.workspace
    .getConfiguration("overseer.sessionIcons")
    .update(state, isDefaultIcon ? undefined : trimmedName, vscode.ConfigurationTarget.Global);
}

async function updateSessionColor(state: SessionIconState, color: string | undefined): Promise<void> {
  if (color !== undefined && !HEX_COLOR_PATTERN.test(color)) {
    return;
  }
  const updatedCustomizations = withSessionColor(readColorCustomizations(), sessionIconSpec(state).colorId, color);
  await vscode.workspace
    .getConfiguration("workbench")
    .update("colorCustomizations", updatedCustomizations, vscode.ConfigurationTarget.Global);
}

const SUGGESTED_ICONS = [
  "loading~spin",
  "sync~spin",
  "gear~spin",
  "terminal",
  "window",
  "debug-pause",
  "debug-start",
  "play",
  "play-circle",
  "circle-filled",
  "circle-outline",
  "record",
  "pass-filled",
  "pass",
  "eye",
  "zap",
  "flame",
  "rocket",
  "warning",
  "error",
];

function panelHtml(nonce: string, cspSource: string, codiconStylesheet: string, comicCss: string): string {
  const iconOptions = SUGGESTED_ICONS.map((iconName) => `<option value="${iconName}"></option>`).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data:; font-src ${cspSource}; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Overseer Settings</title>
<link rel="stylesheet" href="${codiconStylesheet}">
<style nonce="${nonce}">
  :root { color-scheme: light dark; }
  html { scroll-behavior: smooth; }
  @media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }
  body {
    margin: 0;
    padding: 24px;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
  }
  .layout { display: grid; grid-template-columns: 160px minmax(0, 880px); gap: 32px; }
  .toc { position: sticky; top: 24px; align-self: start; display: flex; flex-direction: column; }
  .toc a {
    display: block;
    height: 28px;
    line-height: 28px;
    padding: 0 12px;
    border-left: 2px solid transparent;
    color: var(--vscode-descriptionForeground);
    text-decoration: none;
  }
  .toc a:hover { color: var(--vscode-foreground); background: var(--vscode-list-hoverBackground); }
  .toc a.active { border-left-color: var(--vscode-focusBorder); color: var(--vscode-foreground); font-weight: 600; }
  @media (max-width: 719px) {
    .layout { display: block; }
    .toc { position: static; flex-direction: row; flex-wrap: wrap; margin-bottom: 16px; }
    .toc a { border-left: none; border-bottom: 2px solid transparent; }
    .toc a.active { border-bottom-color: var(--vscode-focusBorder); }
  }
  h1 { margin: 0 0 4px; font-size: 1.4em; font-weight: 600; }
  h2 { margin: 0; font-size: 1.1em; font-weight: 600; }
  .lede, .muted { color: var(--vscode-descriptionForeground); }
  .lede { margin: 0 0 24px; }
  .note { margin: 0 0 12px; }
  section { border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); padding: 16px 0 24px; scroll-margin-top: 24px; }
  .section-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
  .section-head h2 { flex: 1; }
  .section-body.off { opacity: 0.45; }
  button {
    font: inherit;
    padding: 4px 12px;
    border: 1px solid var(--vscode-button-border, transparent);
    color: var(--vscode-button-secondaryForeground);
    background: var(--vscode-button-secondaryBackground);
    cursor: pointer;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button:disabled { opacity: 0.5; cursor: default; }
  button.link { padding: 0; border: none; background: none; color: var(--vscode-textLink-foreground); }
  button.link:hover { background: none; color: var(--vscode-textLink-activeForeground); text-decoration: underline; }
  :focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  input[type="checkbox"] { margin: 0; accent-color: var(--vscode-focusBorder); }
  .switch { display: flex; align-items: center; gap: 8px; height: 28px; cursor: pointer; }
  input[type="text"], input[type="number"], select {
    font: inherit;
    height: 24px;
    box-sizing: border-box;
    padding: 0 6px;
    color: var(--vscode-input-foreground);
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent));
  }
  select { color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border-color: var(--vscode-dropdown-border); }
  input[type="text"] { font-family: var(--vscode-editor-font-family); width: 100%; }
  input[type="number"] { width: 72px; }
  input[type="text"].invalid { border-color: var(--vscode-inputValidation-warningBorder); }
  .session-grid { display: grid; grid-template-columns: 20px minmax(0, 1fr) 180px 20px 72px 88px; column-gap: 12px; align-items: center; }
  .session-grid > * { min-height: 32px; display: flex; align-items: center; }
  .session-grid .codicon { font-size: 16px; justify-content: center; }
  .session-grid .heading { min-height: 24px; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
  .tag { color: var(--vscode-descriptionForeground); font-size: 0.9em; }
  .status-grid { display: grid; grid-template-columns: 20px minmax(0, 1fr) 112px 200px 56px 64px 84px; column-gap: 12px; align-items: center; }
  .status-grid > * { min-height: 32px; display: flex; align-items: center; }
  .status-grid .codicon { font-size: 16px; justify-content: center; }
  .status-grid .heading { min-height: 24px; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
  .status-grid select { width: 100%; }
  .status-actions { gap: 4px; }
  button.icon-button { width: 24px; height: 24px; padding: 0; display: inline-flex; align-items: center; justify-content: center; border: none; background: none; color: var(--vscode-icon-foreground); }
  button.icon-button:hover { background: var(--vscode-toolbar-hoverBackground); }
  .status-grid .empty { grid-column: 1 / -1; }
  .status-footer { display: flex; gap: 8px; margin-top: 12px; }
  .project + .project { margin-top: 16px; }
  .project-head { display: flex; align-items: center; gap: 8px; height: 28px; cursor: pointer; }
  .project-key { font-family: var(--vscode-editor-font-family); font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 0 16px; }
  .project .grid { margin: 4px 0 0 24px; }
  .grid.off { opacity: 0.45; }
  .row { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 4px; cursor: pointer; }
  .row:hover { background: var(--vscode-list-hoverBackground); }
  .row svg { width: 16px; height: 16px; flex: none; }
  .row .name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hex { font-family: var(--vscode-editor-font-family); font-size: 0.9em; }
  .warn { color: var(--vscode-editorWarning-foreground); font-size: 0.9em; }
  input[type="color"] {
    flex: none;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
    background: none;
    cursor: pointer;
  }
  input[type="color"]::-webkit-color-swatch-wrapper { padding: 0; }
  input[type="color"]::-webkit-color-swatch { border: none; }
  .general-row { display: flex; align-items: center; gap: 12px; min-height: 32px; }
  .general-row .muted { margin-left: auto; }
  #main-folders { margin-top: 12px; }
  #main-folder-list span { flex: 1; overflow-wrap: anywhere; font-family: var(--vscode-editor-font-family); }
  .empty { margin: 0; }
${comicCss}
</style>
</head>
<body>
<div class="layout">
  <nav class="toc" aria-label="Sections">
    <a href="#sessions" data-section="sessions">Sessions</a>
    <a href="#statuses" data-section="statuses">Statuses</a>
    <a href="#jira" data-section="jira">Jira</a>
    <a href="#github" data-section="github">GitHub</a>
    <a href="#analyzer" data-section="analyzer">Analyzer</a>
    <a href="#mobile" data-section="mobile">Mobile</a>
    <a href="#general" data-section="general">General</a>
  </nav>
  <main>
    <h1>Overseer settings</h1>
    <p class="lede">Changes save as you make them.</p>

    <section id="sessions">
      <div class="section-head">
        <h2>Session icons</h2>
        <button class="link" id="browse-icons">Browse icons</button>
      </div>
      <p class="note muted">Any Codicon name works. <code>~spin</code> animates <code>loading</code>, <code>sync</code>, and <code>gear</code>. Colors save to <code>workbench.colorCustomizations</code>.</p>
      <div id="session-rows" class="session-grid"></div>
      <datalist id="icon-suggestions">${iconOptions}</datalist>
    </section>

    <section id="statuses">
      <div class="section-head">
        <h2>Session statuses</h2>
        <button id="reset-statuses">Reset to defaults</button>
      </div>
      <p class="note muted">Set one on a session or terminal with <strong>Set Status…</strong> in its right-click menu. The status tints the row's label and adds its badge. The icon shows in the picker and the row's tooltip. A status with <strong>Ask why</strong> on asks for a reason when you set it, and the reason shows in the tooltip.</p>
      <div id="status-rows" class="status-grid"></div>
      <div class="status-footer"><button id="add-status">Add status</button></div>
    </section>

    <section id="jira">
      <div class="section-head">
        <h2>Jira</h2>
        <button id="refresh-projects">Refresh statuses</button>
        <button id="reset-jira">Reset colors</button>
      </div>
      <label class="switch"><input type="checkbox" id="jira-enabled"> Ticket links and status</label>
      <div class="section-body" id="jira-body">
        <p class="note muted">Status comes from the Jira MCP server set in <code>overseer.jira.mcpServer</code>. Turn a project off to skip its status lookups.</p>
        <div id="projects"></div>
      </div>
    </section>

    <section id="github">
      <div class="section-head">
        <h2>GitHub</h2>
        <button id="reset-pr">Reset colors</button>
      </div>
      <label class="switch"><input type="checkbox" id="github-enabled"> Pull request links and status</label>
      <div class="section-body" id="github-body">
        <p class="note muted">Status comes from <code>gh</code>.</p>
        <label class="switch"><input type="checkbox" id="prs-open-only"> Hide merged and closed pull requests</label>
        <div id="pr-statuses" class="grid"></div>
      </div>
    </section>

    <section id="analyzer">
      <div class="section-head"><h2>Analyzer</h2></div>
      <label class="switch"><input type="checkbox" id="analyzer-auto"> Analyze a session on its own after it goes idle</label>
      <div class="section-body" id="analyzer-body">
        <p class="note muted">An auto pass needs all of these. Each gate decision goes to the Overseer output with an <code>[analyzer]</code> prefix.</p>
        <label class="general-row"><input type="number" min="0" step="1" id="analyzer-idleSeconds"> Seconds idle after a busy turn</label>
        <label class="general-row"><input type="number" min="0" step="1" id="analyzer-minNewPrompts"> New prompts since the last pass</label>
        <label class="general-row"><input type="number" min="0" step="1" id="analyzer-minNewKb"> KB of new transcript, or a new link</label>
        <label class="general-row"><input type="number" min="0" step="1" id="analyzer-cooldownMinutes"> Minutes since the last pass</label>
      </div>
    </section>

    <section id="mobile">
      <div class="section-head">
        <h2>Mobile</h2>
        <button id="remove-mobile">Remove from this computer…</button>
      </div>
      <label class="switch"><input type="checkbox" id="mobile-enabled"> Run the Overseer host on this computer</label>
      <p class="note muted">The host keeps sessions running without VS Code and starts at login. Settings Sync never copies this switch. It needs Windows and Node.js 22 or later.</p>
      <div class="general-row" role="status">Host: <span id="mobile-state"></span></div>
      <div id="phones" hidden>
        <div class="general-row" role="status">Phones: <span id="phone-link"></span></div>
        <div id="phone-list"></div>
        <div class="general-row"><button id="pair-phone">Pair a phone…</button><span class="muted">A paired phone can read and control your sessions. It connects over Tailscale only.</span></div>
        <div id="pairing" hidden>
          <p class="note muted">Scan this in the Overseer app. <span id="pairing-expires"></span></p>
          <p class="note"><img id="pairing-qr" alt="Pairing code"></p>
          <button id="copy-pairing-link">Copy link</button>
          <button id="cancel-pairing">Cancel pairing</button>
        </div>
      </div>
      <div id="main-folders" hidden>
        <strong>Project folders</strong>
        <p class="note muted">Add the folders that hold your projects. A paired phone can start a session in any of those projects and make new folders there.</p>
        <div id="main-folder-list"></div>
        <div class="general-row"><button id="add-main-folder">Add folder…</button></div>
      </div>
    </section>

    <section id="general">
      <div class="section-head"><h2>General</h2></div>
      <label class="switch"><input type="checkbox" id="view-sessions"> Sessions view</label>
      <label class="switch"><input type="checkbox" id="view-terminals"> Terminals view</label>
      <label class="switch"><input type="checkbox" id="view-repos"> Repos view</label>
      <label class="switch"><input type="checkbox" id="view-usage"> Usage view</label>
      <label class="switch"><input type="checkbox" id="live-status"> Fetch live ticket and PR status</label>
      <label class="switch"><input type="checkbox" id="artifacts-enabled"> Artifact links</label>
      <label class="switch"><input type="checkbox" id="commits-enabled"> Commit links</label>
      <div class="general-row"><button id="all-settings">All settings…</button><span class="muted">Every <code>overseer.*</code> setting in the Settings editor.</span></div>
    </section>
  </main>
</div>
<script nonce="${nonce}">
  const vscodeApi = acquireVsCodeApi();
  const SVG_NS = "http://www.w3.org/2000/svg";
  const MIN_ICON_CONTRAST = 3;
  const CODICON_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*(~spin)?$/;

  function rgbToHex(cssColor) {
    const rgb = cssColor.match(/\\d+/g) || ["0", "0", "0"];
    return "#" + rgb.slice(0, 3).map((channel) => Number(channel).toString(16).padStart(2, "0")).join("");
  }

  function luminance(hexColor) {
    const channels = [1, 3, 5].map((offset) => parseInt(hexColor.slice(offset, offset + 2), 16) / 255);
    const linear = channels.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  }

  function backgroundHex() {
    return rgbToHex(getComputedStyle(document.body).backgroundColor);
  }

  function contrastRatio(firstHex, secondHex) {
    const [lighter, darker] = [luminance(firstHex), luminance(secondHex)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function glyphIcon(glyphMarkup, color) {
    const icon = document.createElementNS(SVG_NS, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", color);
    icon.setAttribute("stroke-width", "2");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    icon.innerHTML = glyphMarkup;
    return icon;
  }

  function textSpan(className, text) {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    return span;
  }

  function lowContrastText(color) {
    return contrastRatio(color, backgroundHex()) < MIN_ICON_CONTRAST ? "low contrast" : "";
  }

  // The swatch, glyph, and hex update while the picker is open; the color saves when it closes.
  function statusRow(status, saveColor) {
    const row = document.createElement("label");
    row.className = "row";
    const shownColor = status.customColor || resolvedThemeHex(status.colorVariable);
    const picker = document.createElement("input");
    picker.type = "color";
    picker.value = shownColor;
    picker.setAttribute("aria-label", status.name + " color");
    const icon = glyphIcon(status.glyph, shownColor);
    const hex = textSpan("hex muted", shownColor.toUpperCase());
    const warning = textSpan("warn", "");
    const showColor = (color) => {
      icon.setAttribute("stroke", color);
      hex.textContent = color.toUpperCase();
      warning.textContent = lowContrastText(color);
    };
    showColor(shownColor);
    picker.addEventListener("input", () => showColor(picker.value));
    picker.addEventListener("change", () => saveColor(picker.value));
    row.append(picker, icon, textSpan("name", status.name), warning, hex);
    return row;
  }

  function setCodiconClass(element, iconName) {
    const [glyphName, modifier] = iconName.split("~");
    element.className = "codicon codicon-" + glyphName + (modifier === "spin" ? " codicon-modifier-spin" : "");
  }

  // A name the font lacks has no ::before content, which is how an unknown icon is caught before it saves.
  function isKnownCodicon(iconName) {
    if (!CODICON_NAME_PATTERN.test(iconName)) {
      return false;
    }
    const probe = document.createElement("i");
    setCodiconClass(probe, iconName);
    document.body.append(probe);
    const glyphContent = getComputedStyle(probe, "::before").content;
    probe.remove();
    return glyphContent !== "none" && glyphContent !== "normal" && glyphContent !== "";
  }

  function resolvedThemeHex(colorVariable) {
    const probe = document.createElement("span");
    probe.style.color = "var(" + colorVariable + ")";
    document.body.append(probe);
    const resolvedColor = getComputedStyle(probe).color;
    probe.remove();
    return rgbToHex(resolvedColor);
  }

  function sessionRow(sessionIcon) {
    const preview = document.createElement("i");
    setCodiconClass(preview, sessionIcon.icon);
    preview.style.color = sessionIcon.customColor || "var(" + sessionIcon.colorVariable + ")";
    preview.setAttribute("aria-hidden", "true");

    const iconField = document.createElement("input");
    iconField.type = "text";
    iconField.value = sessionIcon.icon;
    iconField.placeholder = sessionIcon.defaultIcon;
    iconField.setAttribute("list", "icon-suggestions");
    iconField.setAttribute("aria-label", sessionIcon.label + " icon");
    iconField.spellcheck = false;
    const iconCell = document.createElement("span");
    iconCell.append(iconField);

    const shownColor = sessionIcon.customColor || resolvedThemeHex(sessionIcon.colorVariable);
    const picker = document.createElement("input");
    picker.type = "color";
    picker.value = shownColor;
    picker.setAttribute("aria-label", sessionIcon.label + " color");
    const pickerCell = document.createElement("span");
    pickerCell.append(picker);
    const hex = textSpan("hex muted", shownColor.toUpperCase());

    const resetCell = document.createElement("span");
    if (sessionIcon.customColor) {
      const resetButton = document.createElement("button");
      resetButton.className = "link";
      resetButton.textContent = "Theme color";
      resetButton.addEventListener("click", () =>
        vscodeApi.postMessage({ type: "setSessionColor", state: sessionIcon.state, color: undefined }),
      );
      resetCell.append(resetButton);
    } else {
      resetCell.append(textSpan("tag", "theme"));
    }

    const label = textSpan("name", sessionIcon.label);
    const warning = textSpan("warn", "");
    const showIcon = () => {
      const iconName = iconField.value.trim() || sessionIcon.defaultIcon;
      const isKnown = isKnownCodicon(iconName);
      iconField.classList.toggle("invalid", !isKnown);
      label.textContent = isKnown ? sessionIcon.label : sessionIcon.label + " · unknown icon";
      if (isKnown) {
        setCodiconClass(preview, iconName);
      }
      return isKnown;
    };
    iconField.addEventListener("input", showIcon);
    iconField.addEventListener("change", () => {
      if (showIcon()) {
        vscodeApi.postMessage({ type: "setSessionIcon", state: sessionIcon.state, iconName: iconField.value });
      }
    });
    picker.addEventListener("input", () => {
      preview.style.color = picker.value;
      hex.textContent = picker.value.toUpperCase();
      warning.textContent = lowContrastText(picker.value);
    });
    picker.addEventListener("change", () =>
      vscodeApi.postMessage({ type: "setSessionColor", state: sessionIcon.state, color: picker.value }),
    );
    const labelCell = document.createElement("span");
    labelCell.append(label, warning);
    return [preview, labelCell, iconCell, pickerCell, hex, resetCell];
  }

  function renderSessionIcons(sessionIcons) {
    const grid = document.getElementById("session-rows");
    const headings = ["", "State", "Icon", "", "Color", ""].map((text) => textSpan("heading", text));
    grid.replaceChildren(...headings, ...sessionIcons.flatMap(sessionRow));
  }

  function renderProjects(projects) {
    const container = document.getElementById("projects");
    container.replaceChildren();
    if (projects.length === 0) {
      container.append(textSpan("empty muted", "No projects yet. A project shows up here once Overseer loads the status of one of its tickets."));
      return;
    }
    for (const project of projects) {
      const block = document.createElement("div");
      block.className = "project";
      const head = document.createElement("label");
      head.className = "project-head";
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.checked = project.isEnabled;
      toggle.addEventListener("change", () =>
        vscodeApi.postMessage({ type: "setProjectEnabled", projectKey: project.key, isEnabled: toggle.checked }),
      );
      const countText = project.isEnabled ? project.statuses.length + " statuses" : "off · no status lookups";
      head.append(toggle, textSpan("project-key", project.key), textSpan("muted", countText));
      const grid = document.createElement("div");
      grid.className = project.isEnabled ? "grid" : "grid off";
      for (const status of project.statuses) {
        grid.append(
          statusRow(status, (color) =>
            vscodeApi.postMessage({ type: "setJiraColor", projectKey: project.key, statusName: status.name, color }),
          ),
        );
      }
      block.append(head, grid);
      container.append(block);
    }
  }

  function renderPrStatuses(prStatuses) {
    const grid = document.getElementById("pr-statuses");
    grid.replaceChildren(
      ...prStatuses.map((status) =>
        statusRow(status, (color) => vscodeApi.postMessage({ type: "setPrColor", statusKey: status.name, color })),
      ),
    );
  }

  // An integration that is off keeps its section visible but dimmed and out of the tab order.
  function setSectionEnabled(bodyId, isEnabled) {
    const body = document.getElementById(bodyId);
    body.classList.toggle("off", !isEnabled);
    body.inert = !isEnabled;
  }

  function renderLinkSettings(linkSettings) {
    document.getElementById("jira-enabled").checked = linkSettings["jira.enabled"];
    document.getElementById("github-enabled").checked = linkSettings["github.enabled"];
    document.getElementById("artifacts-enabled").checked = linkSettings["artifacts.enabled"];
    document.getElementById("commits-enabled").checked = linkSettings["commits.enabled"];
    document.getElementById("prs-open-only").checked = linkSettings["prs.openOnly"];
    document.getElementById("live-status").checked = linkSettings.liveStatus;
    setSectionEnabled("jira-body", linkSettings["jira.enabled"]);
    setSectionEnabled("github-body", linkSettings["github.enabled"]);
  }

  const LINK_SETTING_CHECKBOXES = {
    "jira-enabled": "jira.enabled",
    "github-enabled": "github.enabled",
    "artifacts-enabled": "artifacts.enabled",
    "commits-enabled": "commits.enabled",
    "prs-open-only": "prs.openOnly",
    "live-status": "liveStatus",
  };
  for (const [checkboxId, settingKey] of Object.entries(LINK_SETTING_CHECKBOXES)) {
    const checkbox = document.getElementById(checkboxId);
    checkbox.addEventListener("change", () =>
      vscodeApi.postMessage({ type: "setLinkSetting", settingKey, value: checkbox.checked }),
    );
  }

  const views = ${JSON.stringify(OVERSEER_VIEWS)};
  for (const view of views) {
    const checkbox = document.getElementById("view-" + view);
    checkbox.addEventListener("change", () =>
      vscodeApi.postMessage({ type: "setViewVisible", view, isVisible: checkbox.checked }),
    );
  }

  function renderVisibleViews(visibleViews) {
    for (const view of views) {
      document.getElementById("view-" + view).checked = visibleViews[view];
    }
  }

  const ANALYZER_NUMBER_SETTINGS = ["idleSeconds", "minNewPrompts", "minNewKb", "cooldownMinutes"];
  const analyzerAutoBox = document.getElementById("analyzer-auto");
  analyzerAutoBox.addEventListener("change", () =>
    vscodeApi.postMessage({ type: "setAnalyzerSetting", settingName: "isAutoEnabled", value: analyzerAutoBox.checked }),
  );
  for (const settingName of ANALYZER_NUMBER_SETTINGS) {
    const numberField = document.getElementById("analyzer-" + settingName);
    numberField.addEventListener("change", () => {
      const value = Number(numberField.value);
      if (numberField.value.trim() !== "" && Number.isFinite(value) && value >= 0) {
        vscodeApi.postMessage({ type: "setAnalyzerSetting", settingName, value });
      }
    });
  }

  function renderAnalyzerSettings(analyzerSettings) {
    analyzerAutoBox.checked = analyzerSettings.isAutoEnabled;
    for (const settingName of ANALYZER_NUMBER_SETTINGS) {
      document.getElementById("analyzer-" + settingName).value = String(analyzerSettings[settingName]);
    }
    setSectionEnabled("analyzer-body", analyzerSettings.isAutoEnabled);
  }

  const mobileBox = document.getElementById("mobile-enabled");
  mobileBox.addEventListener("change", () => vscodeApi.postMessage({ type: "setMobileEnabled", isEnabled: mobileBox.checked }));
  document.getElementById("remove-mobile").addEventListener("click", () => vscodeApi.postMessage({ type: "removeMobile" }));
  document.getElementById("add-main-folder").addEventListener("click", () => vscodeApi.postMessage({ type: "addMainFolder" }));

  function mainFolderRow(folder) {
    const row = document.createElement("div");
    row.className = "general-row";
    const removeButton = document.createElement("button");
    removeButton.className = "link";
    removeButton.textContent = "Remove";
    removeButton.setAttribute("aria-label", "Remove " + folder);
    removeButton.addEventListener("click", () => vscodeApi.postMessage({ type: "removeMainFolder", folder }));
    row.append(textSpan("", folder), removeButton);
    return row;
  }

  const pairButton = document.getElementById("pair-phone");
  pairButton.addEventListener("click", () => {
    pairButton.disabled = true;
    vscodeApi.postMessage({ type: "pairPhone" });
  });
  document.getElementById("copy-pairing-link").addEventListener("click", () => vscodeApi.postMessage({ type: "copyPairingLink" }));
  document.getElementById("cancel-pairing").addEventListener("click", () => vscodeApi.postMessage({ type: "cancelPairing" }));

  function phoneRow(phone) {
    const row = document.createElement("div");
    row.className = "general-row";
    const revokeButton = document.createElement("button");
    revokeButton.className = "link";
    revokeButton.textContent = "Revoke";
    revokeButton.setAttribute("aria-label", "Revoke " + phone.name);
    revokeButton.addEventListener("click", () => vscodeApi.postMessage({ type: "revokePhone", phoneId: phone.phoneId }));
    row.append(textSpan("", phone.name), textSpan("muted", phone.seenText), revokeButton);
    return row;
  }

  let shownPhones = "";

  function renderPhones(phonesView, pairing) {
    document.getElementById("phones").hidden = phonesView === undefined;
    document.getElementById("pairing").hidden = pairing === undefined;
    if (phonesView !== undefined) {
      document.getElementById("phone-link").textContent = phonesView.linkText;
      pairButton.disabled = !phonesView.canPair || pairing !== undefined;
      // Rows are kept while nothing changed, so a focused Revoke button keeps its focus.
      if (JSON.stringify(phonesView.phones) !== shownPhones) {
        shownPhones = JSON.stringify(phonesView.phones);
        document.getElementById("phone-list").replaceChildren(...phonesView.phones.map(phoneRow));
      }
    }
    if (pairing === undefined) {
      document.getElementById("pairing-qr").removeAttribute("src");
    } else {
      document.getElementById("pairing-qr").src = pairing.qrImage;
      document.getElementById("pairing-expires").textContent = pairing.expiresText;
    }
  }

  function renderMobileState({ isEnabled, stateText, phones, pairing }) {
    mobileBox.checked = isEnabled;
    document.getElementById("main-folders").hidden = !isEnabled;
    document.getElementById("mobile-state").textContent = stateText;
    renderPhones(phones, pairing);
  }

  let shownStatuses = [];
  let statusColors = [];

  function saveStatuses(statuses) {
    vscodeApi.postMessage({ type: "setSessionStatuses", statuses });
  }

  function iconButton(iconName, label, isDisabled, onClick) {
    const button = document.createElement("button");
    button.className = "icon-button";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.disabled = isDisabled;
    const glyph = document.createElement("i");
    setCodiconClass(glyph, iconName);
    button.append(glyph);
    button.addEventListener("click", onClick);
    return button;
  }

  function withStatusChange(index, changedFields) {
    return shownStatuses.map((status, statusIndex) => (statusIndex === index ? { ...status, ...changedFields } : status));
  }

  function statusColorVariable(colorName) {
    const paletteColor = statusColors.find((color) => color.name === colorName);
    return "var(" + (paletteColor ? paletteColor.colorVariable : "--vscode-foreground") + ")";
  }

  function statusEditorRow(status, index) {
    const preview = document.createElement("i");
    setCodiconClass(preview, status.icon);
    preview.style.color = statusColorVariable(status.color);
    preview.setAttribute("aria-hidden", "true");

    const nameField = document.createElement("input");
    nameField.type = "text";
    nameField.value = status.name;
    nameField.setAttribute("aria-label", "Status name");
    nameField.addEventListener("change", () => {
      const name = nameField.value.trim();
      nameField.classList.toggle("invalid", name === "");
      if (name !== "") {
        saveStatuses(withStatusChange(index, { name }));
      }
    });
    const nameCell = document.createElement("span");
    nameCell.append(nameField);

    const colorPicker = document.createElement("select");
    colorPicker.setAttribute("aria-label", status.name + " color");
    for (const paletteColor of statusColors) {
      const option = document.createElement("option");
      option.value = paletteColor.name;
      option.textContent = paletteColor.name;
      option.selected = paletteColor.name === status.color;
      colorPicker.append(option);
    }
    colorPicker.addEventListener("change", () => {
      preview.style.color = statusColorVariable(colorPicker.value);
      saveStatuses(withStatusChange(index, { color: colorPicker.value }));
    });
    const colorCell = document.createElement("span");
    colorCell.append(colorPicker);

    const iconField = document.createElement("input");
    iconField.type = "text";
    iconField.value = status.icon;
    iconField.setAttribute("list", "icon-suggestions");
    iconField.setAttribute("aria-label", status.name + " icon");
    iconField.spellcheck = false;
    const showIcon = () => {
      const isKnown = isKnownCodicon(iconField.value.trim());
      iconField.classList.toggle("invalid", !isKnown);
      if (isKnown) {
        setCodiconClass(preview, iconField.value.trim());
      }
      return isKnown;
    };
    iconField.addEventListener("input", showIcon);
    iconField.addEventListener("change", () => {
      if (showIcon()) {
        saveStatuses(withStatusChange(index, { icon: iconField.value.trim() }));
      }
    });
    const iconCell = document.createElement("span");
    iconCell.append(iconField);

    const badgeField = document.createElement("input");
    badgeField.type = "text";
    badgeField.value = status.badge;
    badgeField.maxLength = 2;
    badgeField.placeholder = "none";
    badgeField.setAttribute("aria-label", status.name + " badge");
    badgeField.addEventListener("change", () => saveStatuses(withStatusChange(index, { badge: badgeField.value.trim() })));
    const badgeCell = document.createElement("span");
    badgeCell.append(badgeField);

    const asksReasonBox = document.createElement("input");
    asksReasonBox.type = "checkbox";
    asksReasonBox.checked = status.asksReason === true;
    asksReasonBox.setAttribute("aria-label", status.name + " asks for a reason");
    asksReasonBox.addEventListener("change", () => saveStatuses(withStatusChange(index, { asksReason: asksReasonBox.checked })));
    const asksReasonCell = document.createElement("span");
    asksReasonCell.append(asksReasonBox);

    const moveStatus = (offset) => {
      const reordered = [...shownStatuses];
      const [moved] = reordered.splice(index, 1);
      reordered.splice(index + offset, 0, moved);
      saveStatuses(reordered);
    };
    const actionsCell = document.createElement("span");
    actionsCell.className = "status-actions";
    actionsCell.append(
      iconButton("arrow-up", "Move " + status.name + " up", index === 0, () => moveStatus(-1)),
      iconButton("arrow-down", "Move " + status.name + " down", index === shownStatuses.length - 1, () => moveStatus(1)),
      iconButton("trash", "Delete " + status.name, false, () =>
        saveStatuses(shownStatuses.filter((_status, statusIndex) => statusIndex !== index)),
      ),
    );
    return [preview, nameCell, colorCell, iconCell, badgeCell, asksReasonCell, actionsCell];
  }

  function renderSessionStatuses(sessionStatuses, paletteColors) {
    shownStatuses = sessionStatuses;
    statusColors = paletteColors;
    const grid = document.getElementById("status-rows");
    const headings = ["", "Name", "Color", "Icon", "Badge", "Ask why", ""].map((text) => textSpan("heading", text));
    const rows = sessionStatuses.flatMap(statusEditorRow);
    grid.replaceChildren(...headings, ...rows);
    if (sessionStatuses.length === 0) {
      grid.append(textSpan("empty muted", "No statuses. Add one, or reset to the defaults."));
    }
  }

  document.getElementById("add-status").addEventListener("click", () =>
    saveStatuses([...shownStatuses, { name: "New status", color: "gray", icon: "circle-filled", badge: "", asksReason: false, done: false }]),
  );
  document.getElementById("reset-statuses").addEventListener("click", () =>
    vscodeApi.postMessage({ type: "resetSessionStatuses" }),
  );

  const refreshButton = document.getElementById("refresh-projects");
  refreshButton.addEventListener("click", () => {
    refreshButton.disabled = true;
    refreshButton.textContent = "Refreshing…";
    vscodeApi.postMessage({ type: "refreshProjects" });
  });
  document.getElementById("reset-jira").addEventListener("click", () => vscodeApi.postMessage({ type: "resetJiraColors" }));
  document.getElementById("reset-pr").addEventListener("click", () => vscodeApi.postMessage({ type: "resetPrColors" }));
  document.getElementById("all-settings").addEventListener("click", () => vscodeApi.postMessage({ type: "openAllSettings" }));
  document.getElementById("browse-icons").addEventListener("click", () => vscodeApi.postMessage({ type: "openIconReference" }));

  const sections = [...document.querySelectorAll("section")];
  const tocLinks = [...document.querySelectorAll(".toc a")];
  function markActiveSection() {
    const scrolledSections = sections.filter((section) => section.getBoundingClientRect().top <= 64);
    const isAtBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 4;
    const activeSection = isAtBottom ? sections[sections.length - 1] : scrolledSections.pop() || sections[0];
    tocLinks.forEach((link) => link.classList.toggle("active", link.dataset.section === activeSection.id));
  }
  window.addEventListener("scroll", markActiveSection, { passive: true });

  function revealSection(sectionId) {
    document.getElementById(sectionId)?.scrollIntoView();
    tocLinks.forEach((link) => link.classList.toggle("active", link.dataset.section === sectionId));
  }
  tocLinks.forEach((link) =>
    link.addEventListener("click", (event) => {
      event.preventDefault();
      revealSection(link.dataset.section);
    }),
  );

  window.addEventListener("message", (event) => {
    if (event.data.type === "reveal") {
      revealSection(event.data.section);
      return;
    }
    if (event.data.type === "mobileState") {
      renderMobileState(event.data);
      return;
    }
    if (event.data.type !== "state") {
      return;
    }
    const state = event.data.state;
    refreshButton.disabled = false;
    refreshButton.textContent = "Refresh statuses";
    renderSessionIcons(state.sessionIcons);
    renderLinkSettings(state.linkSettings);
    renderVisibleViews(state.visibleViews);
    document.getElementById("main-folder-list").replaceChildren(...state.mainFolders.map(mainFolderRow));
    renderSessionStatuses(state.sessionStatuses, state.statusColors);
    renderProjects(state.projects);
    renderPrStatuses(state.prStatuses);
    renderAnalyzerSettings(state.analyzerSettings);
    markActiveSection();
  });
  vscodeApi.postMessage({ type: "ready" });
</script>
</body>
</html>`;
}
