import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { CommsSendEvent, parseCommsEventLine } from "./commsEvents";
import { commsHookPaths, CommsHookPaths, hasCommsHook, hookScript, withCommsHook, withoutCommsHook } from "./commsHooks";
import { buildCommsModel, CommsAlert, CommsModel, EMPTY_COMMS_MODEL, SEND_RETENTION_MS } from "./commsModel";
import { backupFile, promptOnceToInstall, readSettingsOrWarn, writeSettings } from "./hookInstall";
import { readInboxThreads } from "./inboxThreads";
import { LiveSession } from "./liveParse";
import { tildePath } from "./paths";
import { readCompleteLines } from "./transcriptLines";

const PROMPT_DISMISSED_KEY = "overseer.commsHookPromptDismissed";
const INSTALL_COMMAND_TITLE = "Install Connect Hook";
// fs.watch can miss events on some file systems, and the silence clock needs time to pass, so both sources are also polled.
const POLL_INTERVAL_MS = 15_000;
const WATCH_DEBOUNCE_MS = 300;

export function defaultInboxDir(): string {
  return path.join(os.homedir(), ".agents", "inbox");
}

export interface LiveSessionSource {
  all(): LiveSession[];
  onDidChange: vscode.Event<void>;
}

// Watches the SendMessage event log and the /djt-connect thread folders, and keeps the comms model current.
export class CommsMonitor implements vscode.Disposable {
  private readonly paths: CommsHookPaths;
  private currentModel: CommsModel = EMPTY_COMMS_MODEL;
  private currentModelSignature = "";
  private sends: CommsSendEvent[] = [];
  private eventsReadOffsetBytes = 0;
  private readonly firedAlertKeys = new Set<string>();
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private watchDebounceTimer: NodeJS.Timeout | undefined;
  private rescanInFlight: Promise<void> | undefined;
  private isRescanQueued = false;
  private readonly pollTimer: NodeJS.Timeout;
  private readonly liveSubscription: vscode.Disposable;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private readonly alertEmitter = new vscode.EventEmitter<CommsAlert>();
  readonly onDidChange = this.changeEmitter.event;
  readonly onAlert = this.alertEmitter.event;

  constructor(
    claudeHome: string,
    private readonly inboxDir: string,
    private readonly liveSessions: LiveSessionSource,
    private readonly log: vscode.OutputChannel,
  ) {
    this.paths = commsHookPaths(claudeHome);
    this.liveSubscription = liveSessions.onDidChange(() => void this.rescan());
    this.pollTimer = setInterval(() => void this.rescan(), POLL_INTERVAL_MS);
    void this.rescan();
  }

  get model(): CommsModel {
    return this.currentModel;
  }

  rescan(): Promise<void> {
    if (this.rescanInFlight !== undefined) {
      this.isRescanQueued = true;
      return this.rescanInFlight;
    }
    this.rescanInFlight = this.runRescan().finally(() => {
      this.rescanInFlight = undefined;
      if (this.isRescanQueued) {
        this.isRescanQueued = false;
        void this.rescan();
      }
    });
    return this.rescanInFlight;
  }

  private async runRescan(): Promise<void> {
    this.watchMissingFolders();
    const nowMs = Date.now();
    await this.readNewSends(nowMs);
    const model = buildCommsModel({
      threads: readInboxThreads(this.inboxDir),
      sends: this.sends,
      liveSessions: this.liveSessions.all(),
      nowMs,
    });
    const modelSignature = signatureOf(model);
    this.currentModel = model;
    if (modelSignature !== this.currentModelSignature) {
      this.currentModelSignature = modelSignature;
      this.changeEmitter.fire();
    }
    for (const alert of model.alerts) {
      if (!this.firedAlertKeys.has(alert.key)) {
        this.firedAlertKeys.add(alert.key);
        this.alertEmitter.fire(alert);
      }
    }
  }

  // Reads only the lines appended since the last pass; a shorter file was replaced, so it is read again from the start.
  private async readNewSends(nowMs: number): Promise<void> {
    let eventsFileSize: number;
    try {
      eventsFileSize = fs.statSync(this.paths.eventsFile).size;
    } catch {
      return;
    }
    if (eventsFileSize < this.eventsReadOffsetBytes) {
      this.eventsReadOffsetBytes = 0;
      this.sends = [];
    }
    try {
      for await (const { line, endOffsetBytes } of readCompleteLines(this.paths.eventsFile, this.eventsReadOffsetBytes)) {
        const sendEvent = parseCommsEventLine(line);
        if (sendEvent !== undefined) {
          this.sends.push(sendEvent);
        }
        this.eventsReadOffsetBytes = endOffsetBytes;
      }
    } catch (error) {
      this.log.appendLine(`[comms] Can't read ${this.paths.eventsFile}: ${String(error)}`);
    }
    this.sends = this.sends.filter((sendEvent) => nowMs - sendEvent.atMs <= SEND_RETENTION_MS);
  }

  private watchMissingFolders(): void {
    this.watchFolder(this.paths.eventsDir, false);
    this.watchFolder(this.inboxDir, true);
  }

  // Thread files sit one level down, so the inbox is watched recursively where the platform allows it.
  private watchFolder(folder: string, isRecursive: boolean): void {
    if (this.watchers.has(folder) || !fs.existsSync(folder)) {
      return;
    }
    const scheduleRescan = () => this.scheduleRescan();
    let watcher: fs.FSWatcher;
    try {
      watcher = fs.watch(folder, { recursive: isRecursive }, scheduleRescan);
    } catch {
      try {
        watcher = fs.watch(folder, scheduleRescan);
      } catch (error) {
        this.log.appendLine(`[comms] Can't watch ${folder}: ${String(error)}`);
        return;
      }
    }
    watcher.on("error", () => {
      watcher.close();
      this.watchers.delete(folder);
    });
    this.watchers.set(folder, watcher);
  }

  private scheduleRescan(): void {
    clearTimeout(this.watchDebounceTimer);
    this.watchDebounceTimer = setTimeout(() => void this.rescan(), WATCH_DEBOUNCE_MS);
  }

  dispose(): void {
    this.watchers.forEach((watcher) => watcher.close());
    this.watchers.clear();
    clearTimeout(this.watchDebounceTimer);
    clearInterval(this.pollTimer);
    this.liveSubscription.dispose();
    this.changeEmitter.dispose();
    this.alertEmitter.dispose();
  }
}

function signatureOf(model: CommsModel): string {
  return JSON.stringify({ ...model, linksBySessionId: [...model.linksBySessionId] });
}

export function registerCommsHookCommands(
  context: vscode.ExtensionContext,
  claudeHome: string,
  log: vscode.OutputChannel,
): vscode.Disposable[] {
  const paths = commsHookPaths(claudeHome);
  void promptOnceToInstall(context, {
    settingsFile: paths.settingsFile,
    promptDismissedKey: PROMPT_DISMISSED_KEY,
    message: `Overseer can show sessions messaging each other. It needs a PostToolUse hook on SendMessage in ${tildePath(paths.settingsFile)}.`,
    installCommandTitle: INSTALL_COMMAND_TITLE,
    isInstalled: hasCommsHook,
    install: () => installCommsHook(paths, log),
  });
  return [
    vscode.commands.registerCommand("overseer.installCommsHook", () => installCommsHook(paths, log)),
    vscode.commands.registerCommand("overseer.removeCommsHook", () => removeCommsHook(paths, log)),
  ];
}

async function installCommsHook(paths: CommsHookPaths, log: vscode.OutputChannel): Promise<void> {
  const settings = readSettingsOrWarn(paths.settingsFile);
  if (settings === undefined) {
    return;
  }
  fs.mkdirSync(paths.eventsDir, { recursive: true });
  fs.writeFileSync(paths.scriptFile, hookScript(paths.eventsDir, paths.eventsFile), { mode: 0o755 });
  writeSettings(paths.settingsFile, withCommsHook(settings, paths.scriptFile));
  log.appendLine(`Installed the Connect hook in ${paths.settingsFile}`);
  void vscode.window.showInformationMessage(
    `Overseer: Connect hook installed. Running sessions may need a restart to pick it up. Backup: ${tildePath(backupFile(paths.settingsFile))}`,
  );
}

async function removeCommsHook(paths: CommsHookPaths, log: vscode.OutputChannel): Promise<void> {
  const settings = readSettingsOrWarn(paths.settingsFile);
  if (settings === undefined) {
    return;
  }
  if (!hasCommsHook(settings)) {
    void vscode.window.showInformationMessage("Overseer: no Connect hook to remove.");
    return;
  }
  writeSettings(paths.settingsFile, withoutCommsHook(settings));
  fs.rmSync(paths.scriptFile, { force: true });
  log.appendLine(`Removed the Connect hook from ${paths.settingsFile}`);
  void vscode.window.showInformationMessage("Overseer: Connect hook removed.");
}
