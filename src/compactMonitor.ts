import * as fs from "fs";
import * as vscode from "vscode";
import {
  compactHookPaths,
  CompactHookPaths,
  compactingSessionIds,
  hasCompactHooks,
  hookScript,
  refreshHookScript,
  withCompactHooks,
  withoutCompactHooks,
} from "./compactHooks";
import { backupFile, promptOnceToInstall, readSettingsOrWarn, writeSettings } from "./hookInstall";
import { tildePath } from "./paths";

const PROMPT_DISMISSED_KEY = "overseer.compactHookPromptDismissed";
// fs.watch can miss events on some file systems, and old markers must expire, so the folder is also polled.
const MARKER_POLL_INTERVAL_MS = 15_000;

// Watches the marker folder the compact hooks write, and reports which sessions are compacting.
export class CompactMonitor implements vscode.Disposable {
  private readonly paths: CompactHookPaths;
  private compactingIds = new Set<string>();
  private watcher: fs.FSWatcher | undefined;
  private readonly pollTimer: NodeJS.Timeout;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  constructor(claudeHome: string, private readonly log: vscode.OutputChannel) {
    this.paths = compactHookPaths(claudeHome);
    this.startWatching();
    this.rescan();
    this.pollTimer = setInterval(() => this.rescan(), MARKER_POLL_INTERVAL_MS);
  }

  isCompacting(sessionId: string): boolean {
    return this.compactingIds.has(sessionId);
  }

  private startWatching(): void {
    try {
      fs.mkdirSync(this.paths.markerDir, { recursive: true });
      this.watcher = fs.watch(this.paths.markerDir, () => this.rescan());
    } catch (error) {
      this.log.appendLine(`Can't watch ${this.paths.markerDir}: ${String(error)}`);
    }
  }

  private rescan(): void {
    const latestIds = compactingSessionIds(this.paths.markerDir, Date.now());
    const hasChanged =
      latestIds.size !== this.compactingIds.size || [...latestIds].some((sessionId) => !this.compactingIds.has(sessionId));
    this.compactingIds = latestIds;
    if (hasChanged) {
      this.changeEmitter.fire();
    }
  }

  dispose(): void {
    this.watcher?.close();
    clearInterval(this.pollTimer);
    this.changeEmitter.dispose();
  }
}

export function registerCompactHookCommands(
  context: vscode.ExtensionContext,
  claudeHome: string,
  log: vscode.OutputChannel,
): vscode.Disposable[] {
  const paths = compactHookPaths(claudeHome);
  try {
    if (refreshHookScript(paths)) {
      log.appendLine(`Updated ${paths.scriptFile}`);
    }
  } catch (error) {
    log.appendLine(`Can't update ${paths.scriptFile}: ${String(error)}`);
  }
  void promptOnceToInstall(context, {
    settingsFile: paths.settingsFile,
    promptDismissedKey: PROMPT_DISMISSED_KEY,
    message: `Overseer can show when a session is compacting. It needs a PreCompact and a PostCompact hook in ${tildePath(paths.settingsFile)}.`,
    installCommandTitle: "Install Compact Hooks",
    isInstalled: hasCompactHooks,
    install: () => installCompactHooks(paths, log),
  });
  return [
    vscode.commands.registerCommand("overseer.installCompactHooks", () => installCompactHooks(paths, log)),
    vscode.commands.registerCommand("overseer.removeCompactHooks", () => removeCompactHooks(paths, log)),
  ];
}

async function installCompactHooks(paths: CompactHookPaths, log: vscode.OutputChannel): Promise<void> {
  const settings = readSettingsOrWarn(paths.settingsFile);
  if (settings === undefined) {
    return;
  }
  fs.mkdirSync(paths.markerDir, { recursive: true });
  fs.writeFileSync(paths.scriptFile, hookScript(paths.markerDir), { mode: 0o755 });
  writeSettings(paths.settingsFile, withCompactHooks(settings, paths.scriptFile));
  log.appendLine(`Installed compact hooks in ${paths.settingsFile}`);
  void vscode.window.showInformationMessage(
    `Overseer: compact hooks installed. Running sessions may need a restart to pick them up. Backup: ${tildePath(backupFile(paths.settingsFile))}`,
  );
}

async function removeCompactHooks(paths: CompactHookPaths, log: vscode.OutputChannel): Promise<void> {
  const settings = readSettingsOrWarn(paths.settingsFile);
  if (settings === undefined) {
    return;
  }
  if (!hasCompactHooks(settings)) {
    void vscode.window.showInformationMessage("Overseer: no compact hooks to remove.");
    return;
  }
  writeSettings(paths.settingsFile, withoutCompactHooks(settings));
  fs.rmSync(paths.scriptFile, { force: true });
  log.appendLine(`Removed compact hooks from ${paths.settingsFile}`);
  void vscode.window.showInformationMessage("Overseer: compact hooks removed.");
}
