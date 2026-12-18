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
  withoutPartialFirstLine,
} from "./codexRollout";
import { LiveSession } from "./liveParse";
import { isProcessAlive, readWindowsProcessCreatedAtMs } from "./processTable";

// A resumed session appends to its first day's rollout, so a week of day folders is watched for growth.
const WATCHED_DAY_COUNT = 7;
// Only the newest days are read on first sight; older rollouts are read once they grow, which keeps startup cheap.
const READ_ON_SIGHT_DAY_COUNT = 2;
const NEWLINE_BYTE = 0x0a;
const LARGE_ROLLOUT_BYTES = 1024 * 1024;
const ROLLOUT_TAIL_BYTES = 512 * 1024;
const SESSION_META_MAX_BYTES = 256 * 1024;

interface VerifiedDaemon {
  pid: number;
  startedAtMs: number;
  isSameProcess: boolean;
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

  private verifiedDaemon: VerifiedDaemon | undefined;

  constructor(
    private readonly codexHome: string,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly readProcessCreatedAtMs: (pid: number) => Promise<number | undefined> = readWindowsProcessCreatedAtMs,
  ) {}

  async scan(nowMs: number = Date.now()): Promise<LiveSession[]> {
    const daemon = await this.readDaemon();
    const isDaemonAlive = await this.isDaemonAlive(daemon);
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
  private async isDaemonAlive(daemon: CodexDaemon | undefined): Promise<boolean> {
    if (daemon === undefined || !isProcessAlive(daemon.pid)) {
      return false;
    }
    if (this.platform !== "win32" || daemon.startedAtMs === undefined) {
      return true;
    }
    const cached = this.verifiedDaemon;
    if (cached !== undefined && cached.pid === daemon.pid && cached.startedAtMs === daemon.startedAtMs) {
      return cached.isSameProcess;
    }
    const processCreatedAtMs = await this.readProcessCreatedAtMs(daemon.pid);
    if (processCreatedAtMs === undefined) {
      return false;
    }
    const isSameProcess = isSameDaemonProcess(daemon.startedAtMs, processCreatedAtMs);
    this.verifiedDaemon = { pid: daemon.pid, startedAtMs: daemon.startedAtMs, isSameProcess };
    return isSameProcess;
  }
}

// A long rollout is mostly old turns, so its first read takes session_meta from the head and the current state from the tail.
async function readHeadAndTail(filePath: string, sizeBytes: number): Promise<{ text: string; consumedBytes: number }> {
  const head = await readCompleteLines(filePath, 0, Math.min(SESSION_META_MAX_BYTES, sizeBytes));
  const firstLine = head.text.slice(0, head.text.indexOf("\n") + 1);
  const tailFromByte = sizeBytes - ROLLOUT_TAIL_BYTES;
  const tail = await readCompleteLines(filePath, tailFromByte, sizeBytes);
  return { text: firstLine + withoutPartialFirstLine(tail.text), consumedBytes: tailFromByte + tail.consumedBytes };
}

// A line still being written has no newline yet, so reading stops at the last one and picks the rest up next scan.
async function readCompleteLines(filePath: string, fromByte: number, toByte: number): Promise<{ text: string; consumedBytes: number }> {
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
