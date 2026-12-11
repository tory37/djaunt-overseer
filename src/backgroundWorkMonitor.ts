import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { BackgroundTask, BackgroundWorkState, createBackgroundWorkState, foldBackgroundWork, inFlightTasks } from "./backgroundWork";
import { SessionMeta } from "./indexer";
import { LiveSessionMonitor } from "./liveSessions";
import { ConcurrencyLimiter } from "./linkView";
import { encodeProjectDir, projectsDir } from "./paths";
import { readCompleteLines } from "./transcriptLines";

const MAX_CONCURRENT_READS = 2;
const WATCH_DEBOUNCE_MS = 500;
const WAKEUP_RECHECK_MS = 30_000;
const FOLD_BATCH_LINES = 500;

interface SessionScan {
  transcriptFile: string;
  byteOffset: number;
  state: BackgroundWorkState;
  watcher: fs.FSWatcher | undefined;
  watchDebounceTimer: NodeJS.Timeout | undefined;
}

interface BackgroundWorkMonitorDependencies {
  claudeHome: string;
  liveMonitor: LiveSessionMonitor;
  findSessionMeta: (sessionId: string) => SessionMeta | undefined;
  log: vscode.OutputChannel;
}

// Follows the live sessions' transcripts for subagents, watches, and wakeups still running.
export class BackgroundWorkMonitor implements vscode.Disposable {
  private readonly scans = new Map<string, SessionScan>();
  private readonly readsInFlight = new Map<string, Promise<void>>();
  private readonly rereadRequested = new Set<string>();
  private readonly readLimiter = new ConcurrencyLimiter(MAX_CONCURRENT_READS);
  private shownFingerprint = "";
  private wakeupTimer: NodeJS.Timeout | undefined;
  private readonly liveListener: vscode.Disposable;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly dependencies: BackgroundWorkMonitorDependencies) {
    this.liveListener = dependencies.liveMonitor.onDidChange(() => this.refresh());
    this.refresh();
  }

  tasksFor(sessionId: string, nowMs = Date.now()): BackgroundTask[] {
    const scan = this.scans.get(sessionId);
    return scan === undefined ? [] : inFlightTasks(scan.state, nowMs);
  }

  // Also called when the index changes, since a session too new for the index may have been looked for in the wrong folder.
  refresh(): void {
    const liveSessionIds = new Set(this.dependencies.liveMonitor.statuses().keys());
    for (const sessionId of [...this.scans.keys()]) {
      if (!liveSessionIds.has(sessionId)) {
        this.dropScan(sessionId);
      }
    }
    for (const sessionId of liveSessionIds) {
      void this.read(sessionId);
    }
    this.evaluate();
  }

  private read(sessionId: string): Promise<void> {
    const readInFlight = this.readsInFlight.get(sessionId);
    if (readInFlight !== undefined) {
      this.rereadRequested.add(sessionId);
      return readInFlight;
    }
    const readRun = this.readLimiter
      .run(() => this.runRead(sessionId))
      .catch((error: unknown) => this.dependencies.log.appendLine(`Background work read failed for ${sessionId}: ${String(error)}`))
      .finally(() => {
        this.readsInFlight.delete(sessionId);
        this.evaluate();
        if (this.rereadRequested.delete(sessionId)) {
          void this.read(sessionId);
        }
      });
    this.readsInFlight.set(sessionId, readRun);
    return readRun;
  }

  private async runRead(sessionId: string): Promise<void> {
    const isStillLive = this.dependencies.liveMonitor.get(sessionId) !== undefined;
    const transcriptFile = this.transcriptFileOf(sessionId);
    if (!isStillLive || transcriptFile === undefined) {
      return;
    }
    let scan = this.scans.get(sessionId);
    if (scan === undefined || scan.transcriptFile !== transcriptFile) {
      if (scan !== undefined) {
        this.dropScan(sessionId);
      }
      scan = { transcriptFile, byteOffset: 0, state: createBackgroundWorkState(), watcher: undefined, watchDebounceTimer: undefined };
      this.scans.set(sessionId, scan);
    }
    const stats = await fs.promises.stat(transcriptFile).catch(() => undefined);
    const isDroppedWhileWaiting = this.scans.get(sessionId) !== scan;
    if (stats === undefined || isDroppedWhileWaiting) {
      return;
    }
    scan.watcher ??= this.watchTranscript(sessionId, transcriptFile);
    // A rewritten transcript is shorter than what was read, so it is read again from the start.
    if (stats.size < scan.byteOffset) {
      scan.byteOffset = 0;
      scan.state = createBackgroundWorkState();
    }
    if (stats.size === scan.byteOffset) {
      return;
    }
    let pendingLines: string[] = [];
    for await (const { line, endOffsetBytes } of readCompleteLines(transcriptFile, scan.byteOffset)) {
      pendingLines.push(line);
      scan.byteOffset = endOffsetBytes;
      if (pendingLines.length >= FOLD_BATCH_LINES) {
        scan.state = foldBackgroundWork(scan.state, pendingLines);
        pendingLines = [];
      }
    }
    scan.state = foldBackgroundWork(scan.state, pendingLines);
  }

  // The index knows the transcript; a session too new for it sits in its cwd's project folder.
  private transcriptFileOf(sessionId: string): string | undefined {
    const indexedFile = this.dependencies.findSessionMeta(sessionId)?.transcriptFile;
    if (indexedFile !== undefined) {
      return indexedFile;
    }
    const liveCwd = this.dependencies.liveMonitor.get(sessionId)?.cwd;
    return liveCwd === undefined
      ? undefined
      : path.join(projectsDir(this.dependencies.claudeHome), encodeProjectDir(liveCwd), `${sessionId}.jsonl`);
  }

  private watchTranscript(sessionId: string, transcriptFile: string): fs.FSWatcher | undefined {
    try {
      return fs.watch(transcriptFile, () => {
        const scan = this.scans.get(sessionId);
        if (scan === undefined) {
          return;
        }
        clearTimeout(scan.watchDebounceTimer);
        scan.watchDebounceTimer = setTimeout(() => void this.read(sessionId), WATCH_DEBOUNCE_MS);
      });
    } catch (error) {
      this.dependencies.log.appendLine(`Can't watch ${transcriptFile} for background work: ${String(error)}`);
      return undefined;
    }
  }

  private dropScan(sessionId: string): void {
    const scan = this.scans.get(sessionId);
    if (scan === undefined) {
      return;
    }
    clearTimeout(scan.watchDebounceTimer);
    scan.watcher?.close();
    this.scans.delete(sessionId);
  }

  // Fires only when the in-flight lists change; while a wakeup waits, a timer recounts its minutes and clears it once due.
  private evaluate(): void {
    const nowMs = Date.now();
    const tasksBySession = [...this.scans.keys()].sort().map((sessionId) => [sessionId, this.tasksFor(sessionId, nowMs)] as const);
    const fingerprint = JSON.stringify(
      tasksBySession.map(([sessionId, tasks]) => [sessionId, tasks.map((task) => task.toolUseId)]),
    );
    const hasPendingWakeup = tasksBySession.some(([, tasks]) => tasks.some((task) => task.kind === "wakeup"));
    if (hasPendingWakeup && this.wakeupTimer === undefined) {
      this.wakeupTimer = setInterval(() => this.recheckWakeups(), WAKEUP_RECHECK_MS);
    } else if (!hasPendingWakeup && this.wakeupTimer !== undefined) {
      clearInterval(this.wakeupTimer);
      this.wakeupTimer = undefined;
    }
    if (fingerprint !== this.shownFingerprint) {
      this.shownFingerprint = fingerprint;
      this.changeEmitter.fire();
    }
  }

  private recheckWakeups(): void {
    const fingerprintBefore = this.shownFingerprint;
    this.evaluate();
    if (this.shownFingerprint === fingerprintBefore) {
      this.changeEmitter.fire();
    }
  }

  dispose(): void {
    this.liveListener.dispose();
    clearInterval(this.wakeupTimer);
    for (const sessionId of [...this.scans.keys()]) {
      this.dropScan(sessionId);
    }
    this.changeEmitter.dispose();
  }
}
