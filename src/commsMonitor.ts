import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { CommsSendEvent, eventLineAtMs, eventLinesWithinRetention, isUnreadableEventLine, parseCommsEventLine } from "./commsEvents";
import { commsHookPaths, CommsHookPaths, hasCommsHook, hookScript, withCommsHook, withoutCommsHook } from "./commsHooks";
import { buildCommsModel, CommsAlert, CommsModel, EMPTY_COMMS_MODEL, SEND_RETENTION_MS } from "./commsModel";
import { backupFile, promptOnceToInstall, readSettingsOrWarn, writeSettings } from "./hookInstall";
import { readInboxThreads } from "./inboxThreads";
import { LiveSession } from "./liveParse";
import { tildePath } from "./paths";
import { KeyValueStore } from "./registry";
import { readCompleteLines } from "./transcriptLines";

const PROMPT_DISMISSED_KEY = "overseer.commsHookPromptDismissed";
const INSTALL_COMMAND_TITLE = "Install Connect Hook";
// fs.watch can miss events on some file systems, and the silence clock needs time to pass, so both sources are also polled.
const POLL_INTERVAL_MS = 15_000;
const WATCH_DEBOUNCE_MS = 300;
// Shared by every window, so an alert fires once across reloads. Windows that rescan at the same moment can still both fire it.
const FIRED_ALERTS_KEY = "overseer.firedCommsAlerts";
export const FIRED_ALERT_TTL_MS = 7 * 24 * 60 * 60_000;
export const MAX_EVENTS_FILE_BYTES = 5 * 1024 * 1024;
const TRIM_TEMP_SUFFIX = ".trim";
// A trim takes well under this; an older temp file was left by a window that died mid-trim.
const ABANDONED_TRIM_MS = 60_000;
const MAX_REMEMBERED_SESSION_NAMES = 500;

export type FiredAlertTimes = Record<string, number>;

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
  private unreadableSendTimesMs: number[] = [];
  private eventsReadOffsetBytes = 0;
  private eventsFileInode: number | undefined;
  private readonly rememberedSessionNames = new Map<string, string>();
  private isDisposed = false;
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
    private readonly alertStore: KeyValueStore,
    private readonly log: Pick<vscode.OutputChannel, "appendLine">,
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
    if (this.isDisposed) {
      return Promise.resolve();
    }
    if (this.rescanInFlight !== undefined) {
      this.isRescanQueued = true;
      return this.rescanInFlight;
    }
    this.rescanInFlight = this.runRescan().finally(() => {
      this.rescanInFlight = undefined;
      if (this.isRescanQueued && !this.isDisposed) {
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
    await this.trimEventsFileIfLarge(nowMs);
    if (this.isDisposed) {
      return;
    }
    const liveSessions = this.liveSessions.all();
    this.rememberSessionNames(liveSessions);
    const model = buildCommsModel({
      threads: readInboxThreads(this.inboxDir),
      sends: this.sends,
      liveSessions,
      nowMs,
      rememberedSessionNames: this.rememberedSessionNames,
      unreadableSendTimesMs: this.unreadableSendTimesMs,
    });
    const modelSignature = signatureOf(model);
    this.currentModel = model;
    if (modelSignature !== this.currentModelSignature) {
      this.currentModelSignature = modelSignature;
      this.changeEmitter.fire();
    }
    await this.fireNewAlerts(model.alerts, nowMs);
  }

  private async fireNewAlerts(alerts: CommsAlert[], nowMs: number): Promise<void> {
    const storedTimes = this.alertStore.get<FiredAlertTimes>(FIRED_ALERTS_KEY) ?? {};
    const { newAlerts, firedAlertTimes } = unfiredAlerts(alerts, storedTimes, nowMs);
    if (newAlerts.length === 0 && Object.keys(firedAlertTimes).length === Object.keys(storedTimes).length) {
      return;
    }
    await this.alertStore.update(FIRED_ALERTS_KEY, firedAlertTimes);
    newAlerts.forEach((alert) => this.alertEmitter.fire(alert));
  }

  private rememberSessionNames(liveSessions: readonly LiveSession[]): void {
    for (const liveSession of liveSessions) {
      if (liveSession.name !== undefined && liveSession.name !== "") {
        this.rememberedSessionNames.delete(liveSession.sessionId);
        this.rememberedSessionNames.set(liveSession.sessionId, liveSession.name);
      }
    }
    for (const sessionId of this.rememberedSessionNames.keys()) {
      if (this.rememberedSessionNames.size <= MAX_REMEMBERED_SESSION_NAMES) {
        break;
      }
      this.rememberedSessionNames.delete(sessionId);
    }
  }

  // Reads only the lines appended since the last pass; a replaced or shorter file is read again from the start.
  private async readNewSends(nowMs: number): Promise<void> {
    let eventsFileStats: fs.Stats;
    try {
      eventsFileStats = fs.statSync(this.paths.eventsFile);
    } catch {
      return;
    }
    const isReplaced = this.eventsFileInode !== undefined && eventsFileStats.ino !== this.eventsFileInode;
    if (isReplaced || eventsFileStats.size < this.eventsReadOffsetBytes) {
      this.eventsReadOffsetBytes = 0;
      this.sends = [];
      this.unreadableSendTimesMs = [];
    }
    this.eventsFileInode = eventsFileStats.ino;
    try {
      for await (const { line, endOffsetBytes } of readCompleteLines(this.paths.eventsFile, this.eventsReadOffsetBytes)) {
        const sendEvent = parseCommsEventLine(line);
        if (sendEvent !== undefined) {
          this.sends.push(sendEvent);
        } else if (isUnreadableEventLine(line)) {
          this.unreadableSendTimesMs.push(eventLineAtMs(line) ?? nowMs);
        }
        this.eventsReadOffsetBytes = endOffsetBytes;
      }
    } catch (error) {
      this.log.appendLine(`[comms] Can't read ${this.paths.eventsFile}: ${String(error)}`);
    }
    this.sends = this.sends.filter((sendEvent) => nowMs - sendEvent.atMs <= SEND_RETENTION_MS);
    this.unreadableSendTimesMs = this.unreadableSendTimesMs.filter((atMs) => nowMs - atMs <= SEND_RETENTION_MS);
  }

  private async trimEventsFileIfLarge(nowMs: number): Promise<void> {
    try {
      await trimEventsFile(this.paths.eventsFile, nowMs, MAX_EVENTS_FILE_BYTES);
    } catch (error) {
      this.log.appendLine(`[comms] Can't trim ${this.paths.eventsFile}: ${String(error)}`);
    }
  }

  private watchMissingFolders(): void {
    if (this.isDisposed) {
      return;
    }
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
    if (this.isDisposed) {
      return;
    }
    clearTimeout(this.watchDebounceTimer);
    this.watchDebounceTimer = setTimeout(() => void this.rescan(), WATCH_DEBOUNCE_MS);
  }

  dispose(): void {
    this.isDisposed = true;
    this.watchers.forEach((watcher) => watcher.close());
    this.watchers.clear();
    clearTimeout(this.watchDebounceTimer);
    clearInterval(this.pollTimer);
    this.liveSubscription.dispose();
    this.changeEmitter.dispose();
    this.alertEmitter.dispose();
  }
}

export function unfiredAlerts(
  alerts: readonly CommsAlert[],
  storedTimes: FiredAlertTimes,
  nowMs: number,
): { newAlerts: CommsAlert[]; firedAlertTimes: FiredAlertTimes } {
  const firedAlertTimes: FiredAlertTimes = Object.fromEntries(
    Object.entries(storedTimes).filter(([, firedAtMs]) => typeof firedAtMs === "number" && nowMs - firedAtMs <= FIRED_ALERT_TTL_MS),
  );
  const newAlerts = alerts.filter((alert) => !(alert.key in firedAlertTimes));
  newAlerts.forEach((alert) => (firedAlertTimes[alert.key] = nowMs));
  return { newAlerts, firedAlertTimes };
}

// The temp file is created exclusively, so a second window that finds it skips this pass.
export async function trimEventsFile(eventsFile: string, nowMs: number, maxBytes: number): Promise<boolean> {
  let eventsFileSize: number;
  try {
    eventsFileSize = (await fs.promises.stat(eventsFile)).size;
  } catch {
    return false;
  }
  if (eventsFileSize <= maxBytes) {
    return false;
  }
  const tempFile = `${eventsFile}${TRIM_TEMP_SUFFIX}`;
  let tempHandle: fs.promises.FileHandle;
  try {
    tempHandle = await fs.promises.open(tempFile, "wx");
  } catch {
    await removeAbandonedTrim(tempFile, nowMs);
    return false;
  }
  try {
    const eventsBuffer = await fs.promises.readFile(eventsFile);
    const linesWithinRetention = eventLinesWithinRetention(eventsBuffer.toString("utf8"), nowMs, SEND_RETENTION_MS);
    // A day of large sends can outgrow the cap, so the trim always shrinks the file or it would rewrite it on every rescan.
    const keptLines = newestLinesWithinBytes(linesWithinRetention, maxBytes / 2);
    await tempHandle.writeFile(keptLines.map((line) => `${line}\n`).join(""));
    // Lines the hook appended while this pass read the file move over too.
    const appendedBytes = await readFrom(eventsFile, eventsBuffer.length);
    await tempHandle.writeFile(appendedBytes);
    await tempHandle.close();
    await fs.promises.rename(tempFile, eventsFile);
    return true;
  } catch (error) {
    await tempHandle.close().catch(() => undefined);
    await fs.promises.rm(tempFile, { force: true });
    throw error;
  }
}

export function newestLinesWithinBytes(lines: readonly string[], maxBytes: number): string[] {
  const keptLines: string[] = [];
  let keptBytes = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const lineBytes = Buffer.byteLength(lines[index]) + 1;
    if (keptBytes + lineBytes > maxBytes) {
      break;
    }
    keptLines.unshift(lines[index]);
    keptBytes += lineBytes;
  }
  return keptLines;
}

async function readFrom(file: string, startOffsetBytes: number): Promise<Buffer> {
  const fileHandle = await fs.promises.open(file, "r");
  try {
    const { size } = await fileHandle.stat();
    const tailBuffer = Buffer.alloc(Math.max(0, size - startOffsetBytes));
    await fileHandle.read(tailBuffer, 0, tailBuffer.length, startOffsetBytes);
    return tailBuffer;
  } finally {
    await fileHandle.close();
  }
}

async function removeAbandonedTrim(tempFile: string, nowMs: number): Promise<void> {
  try {
    const { mtimeMs } = await fs.promises.stat(tempFile);
    if (nowMs - mtimeMs > ABANDONED_TRIM_MS) {
      await fs.promises.rm(tempFile, { force: true });
    }
  } catch {
    return;
  }
}

function signatureOf(model: CommsModel): string {
  return JSON.stringify({ ...model, linksBySessionId: [...model.linksBySessionId] });
}

export function registerCommsHookCommands(
  context: vscode.ExtensionContext,
  claudeHome: string,
  log: vscode.OutputChannel,
  onHookChanged: () => void,
): vscode.Disposable[] {
  const paths = commsHookPaths(claudeHome);
  const install = async (): Promise<void> => {
    await installCommsHook(paths, log);
    onHookChanged();
  };
  const remove = async (): Promise<void> => {
    await removeCommsHook(paths, log);
    onHookChanged();
  };
  void promptOnceToInstall(context, {
    settingsFile: paths.settingsFile,
    promptDismissedKey: PROMPT_DISMISSED_KEY,
    message: `Overseer can show sessions messaging each other. It needs a PostToolUse hook on SendMessage in ${tildePath(paths.settingsFile)}.`,
    installCommandTitle: INSTALL_COMMAND_TITLE,
    isInstalled: hasCommsHook,
    install,
  });
  return [
    vscode.commands.registerCommand("overseer.installCommsHook", install),
    vscode.commands.registerCommand("overseer.removeCommsHook", remove),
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
