import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  applyRolloutLines,
  CodexDaemon,
  CodexRolloutSummary,
  codexLiveSession,
  emptyRolloutSummary,
  isRolloutFileName,
  isSameDaemonProcess,
  parseDaemonPidFile,
  rolloutDayDirs,
} from "./codexRollout";
import { LiveSession } from "./liveParse";
import { isProcessAlive, readWindowsProcessCreatedAtMs, RETRY_COOLDOWN_MS } from "./processTable";

// A resumed session appends to its first day's rollout, so a week of day folders is watched for growth.
const WATCHED_DAY_COUNT = 7;
// Only the newest days are read on first sight; older rollouts are read once they grow, which keeps startup cheap.
const READ_ON_SIGHT_DAY_COUNT = 2;
const NEWLINE_BYTE = 0x0a;
const LARGE_ROLLOUT_BYTES = 1024 * 1024;
const ROLLOUT_TAIL_BYTES = 512 * 1024;
const READ_CHUNK_BYTES = 256 * 1024;
const SESSION_META_MAX_BYTES = 8 * 1024 * 1024;
const TURN_MARKERS = ["turn_context", "task_started", "task_complete", "abort", "interrupt"];

interface DaemonCheck {
  pid: number;
  startedAtMs: number;
  isSameProcess: boolean | undefined;
  retryAtMs: number;
}

interface TrackedRollout {
  summary: CodexRolloutSummary | undefined;
  readBytes: number;
  sizeBytes: number;
  lastGrowthMs: number | undefined;
}

export function defaultCodexHome(): string {
  return path.join(os.homedir(), ".codex");
}

export function codexSessionsDir(codexHome: string): string {
  return path.join(codexHome, "sessions");
}

export class CodexSessionScanner {
  private readonly rollouts = new Map<string, TrackedRollout>();

  private daemonCheck: DaemonCheck | undefined;

  constructor(
    private readonly codexHome: string,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly readProcessCreatedAtMs: (pid: number) => Promise<number | undefined> = readWindowsProcessCreatedAtMs,
  ) {}

  async scan(nowMs: number = Date.now()): Promise<LiveSession[]> {
    const daemon = await this.readDaemon();
    const isDaemonAlive = await this.isDaemonAlive(daemon, nowMs);
    const seenPaths = new Set<string>();
    const liveSessions: LiveSession[] = [];
    const dayDirs = rolloutDayDirs(nowMs, WATCHED_DAY_COUNT);
    for (const [dayIndex, dayDir] of dayDirs.entries()) {
      const isReadOnSight = dayIndex < READ_ON_SIGHT_DAY_COUNT;
      const dayPath = path.join(codexSessionsDir(this.codexHome), ...dayDir.split("/"));
      const fileNames = await fs.promises.readdir(dayPath).catch(() => [] as string[]);
      for (const fileName of fileNames.filter(isRolloutFileName)) {
        const rolloutPath = path.join(dayPath, fileName);
        seenPaths.add(rolloutPath);
        const tracked = await this.track(rolloutPath, isReadOnSight, nowMs);
        if (tracked?.summary === undefined) {
          continue;
        }
        const liveSession = codexLiveSession(tracked.summary, {
          isDaemonAlive,
          daemonStartedAtMs: daemon?.startedAtMs,
          lastGrowthMs: tracked.lastGrowthMs,
          nowMs,
        });
        if (liveSession !== undefined) {
          liveSessions.push(liveSession);
        }
      }
    }
    for (const trackedPath of [...this.rollouts.keys()].filter((trackedPath) => !seenPaths.has(trackedPath))) {
      this.rollouts.delete(trackedPath);
    }
    return liveSessions;
  }

  // File size, not mtime, is the growth signal: Windows keeps a growing rollout's mtime at its creation time.
  private async track(rolloutPath: string, isReadOnSight: boolean, nowMs: number): Promise<TrackedRollout | undefined> {
    const sizeBytes = await fs.promises.stat(rolloutPath).then((stats) => stats.size).catch(() => undefined);
    if (sizeBytes === undefined) {
      return undefined;
    }
    const previous = this.rollouts.get(rolloutPath);
    if (previous === undefined && !isReadOnSight) {
      const baseline: TrackedRollout = { summary: undefined, readBytes: 0, sizeBytes, lastGrowthMs: undefined };
      this.rollouts.set(rolloutPath, baseline);
      return baseline;
    }
    if (previous !== undefined && sizeBytes === previous.sizeBytes) {
      return previous;
    }
    const hasGrown = previous !== undefined && sizeBytes > previous.sizeBytes;
    const wasRewritten = previous !== undefined && sizeBytes < previous.readBytes;
    const startFrom = previous === undefined || wasRewritten ? undefined : previous;
    const summaryBefore = startFrom?.summary ?? emptyRolloutSummary();
    const readFromByte = startFrom?.summary === undefined ? 0 : startFrom.readBytes;
    const isLargeFirstRead = readFromByte === 0 && sizeBytes > LARGE_ROLLOUT_BYTES;
    const { text, consumedBytes } = isLargeFirstRead
      ? await readHeadAndTail(rolloutPath, sizeBytes)
      : await readCompleteLines(rolloutPath, readFromByte, sizeBytes);
    const summary = applyRolloutLines(summaryBefore, text);
    const lastGrowthMs = hasGrown ? nowMs : (previous?.lastGrowthMs ?? summary.lastEventMs);
    const tracked: TrackedRollout = { summary, readBytes: readFromByte + consumedBytes, sizeBytes, lastGrowthMs };
    this.rollouts.set(rolloutPath, tracked);
    return tracked;
  }

  private async readDaemon(): Promise<CodexDaemon | undefined> {
    const pidFilePath = path.join(this.codexHome, "app-server-daemon", "daemon.pid");
    const pidFileText = await fs.promises.readFile(pidFilePath, "utf8").catch(() => "");
    return parseDaemonPidFile(pidFileText, this.platform);
  }

  // Off Windows the pid file has no start time to check, so a reused pid passes and the stalled-turn backstop covers it.
  // A start time that can't be read is not proof of death, so the pid alone decides until a retry can check it.
  private async isDaemonAlive(daemon: CodexDaemon | undefined, nowMs: number): Promise<boolean> {
    if (daemon === undefined || !isProcessAlive(daemon.pid)) {
      return false;
    }
    if (this.platform !== "win32" || daemon.startedAtMs === undefined) {
      return true;
    }
    const cached = this.daemonCheck;
    const isCachedDaemon = cached !== undefined && cached.pid === daemon.pid && cached.startedAtMs === daemon.startedAtMs;
    if (isCachedDaemon && cached.isSameProcess !== undefined) {
      return cached.isSameProcess;
    }
    if (isCachedDaemon && nowMs < cached.retryAtMs) {
      return true;
    }
    const processCreatedAtMs = await this.readProcessCreatedAtMs(daemon.pid);
    const isSameProcess =
      processCreatedAtMs === undefined ? undefined : isSameDaemonProcess(daemon.startedAtMs, processCreatedAtMs);
    this.daemonCheck = { pid: daemon.pid, startedAtMs: daemon.startedAtMs, isSameProcess, retryAtMs: nowMs + RETRY_COOLDOWN_MS };
    return isSameProcess ?? true;
  }
}

// A long rollout is mostly old turns, so its first read parses only session_meta, the turn markers, and the tail.
async function readHeadAndTail(filePath: string, sizeBytes: number): Promise<{ text: string; consumedBytes: number }> {
  const fileHandle = await fs.promises.open(filePath, "r").catch(() => undefined);
  if (fileHandle === undefined) {
    return { text: "", consumedBytes: 0 };
  }
  try {
    const firstLine = await readFirstLine(fileHandle, Math.min(SESSION_META_MAX_BYTES, sizeBytes));
    if (firstLine === undefined) {
      return { text: "", consumedBytes: 0 };
    }
    const middle = await readTurnMarkerLines(fileHandle, firstLine.length, sizeBytes - ROLLOUT_TAIL_BYTES);
    const tail = await readCompleteLines(filePath, middle.nextLineByte, sizeBytes);
    return { text: firstLine.toString("utf8") + middle.text + tail.text, consumedBytes: middle.nextLineByte + tail.consumedBytes };
  } finally {
    await fileHandle.close();
  }
}

async function readFirstLine(fileHandle: fs.promises.FileHandle, maxBytes: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let readBytes = 0;
  while (readBytes < maxBytes) {
    const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, maxBytes - readBytes));
    const { bytesRead } = await fileHandle.read(chunk, 0, chunk.length, readBytes);
    if (bytesRead === 0) {
      return undefined;
    }
    const newlineIndex = chunk.subarray(0, bytesRead).indexOf(NEWLINE_BYTE);
    if (newlineIndex !== -1) {
      return Buffer.concat([...chunks, chunk.subarray(0, newlineIndex + 1)]);
    }
    chunks.push(chunk.subarray(0, bytesRead));
    readBytes += bytesRead;
  }
  return undefined;
}

// Reads whole lines that start before stopByte, keeping only the few that can change the summary's turn state or model.
async function readTurnMarkerLines(
  fileHandle: fs.promises.FileHandle,
  fromByte: number,
  stopByte: number,
): Promise<{ text: string; nextLineByte: number }> {
  const markerLines: string[] = [];
  let nextLineByte = fromByte;
  let chunkFromByte = fromByte;
  let unfinishedLine = Buffer.alloc(0);
  while (nextLineByte < stopByte) {
    const chunk = Buffer.alloc(READ_CHUNK_BYTES);
    const { bytesRead } = await fileHandle.read(chunk, 0, chunk.length, chunkFromByte);
    if (bytesRead === 0) {
      break;
    }
    chunkFromByte += bytesRead;
    let pending = Buffer.concat([unfinishedLine, chunk.subarray(0, bytesRead)]);
    let newlineIndex = pending.indexOf(NEWLINE_BYTE);
    while (newlineIndex !== -1 && nextLineByte < stopByte) {
      const line = pending.subarray(0, newlineIndex + 1);
      if (TURN_MARKERS.some((marker) => line.includes(marker))) {
        markerLines.push(line.toString("utf8"));
      }
      nextLineByte += line.length;
      pending = pending.subarray(newlineIndex + 1);
      newlineIndex = pending.indexOf(NEWLINE_BYTE);
    }
    unfinishedLine = pending;
  }
  return { text: markerLines.join(""), nextLineByte };
}

// A line still being written has no newline yet, so reading stops at the last one and picks the rest up next scan.
export async function readCompleteLines(filePath: string, fromByte: number, toByte: number): Promise<{ text: string; consumedBytes: number }> {
  if (toByte <= fromByte) {
    return { text: "", consumedBytes: 0 };
  }
  const fileHandle = await fs.promises.open(filePath, "r").catch(() => undefined);
  if (fileHandle === undefined) {
    return { text: "", consumedBytes: 0 };
  }
  try {
    const buffer = Buffer.alloc(toByte - fromByte);
    const { bytesRead } = await fileHandle.read(buffer, 0, buffer.length, fromByte);
    const lastNewlineIndex = buffer.subarray(0, bytesRead).lastIndexOf(NEWLINE_BYTE);
    const consumedBytes = lastNewlineIndex + 1;
    return { text: buffer.subarray(0, consumedBytes).toString("utf8"), consumedBytes };
  } finally {
    await fileHandle.close();
  }
}
