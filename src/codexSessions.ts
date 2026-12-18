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
  parseDaemonPidFile,
  rolloutDayDirs,
} from "./codexRollout";
import { LiveSession } from "./liveParse";
import { isProcessAlive } from "./processTable";

// A resumed session appends to its first day's rollout, so a week of day folders is watched for growth.
const WATCHED_DAY_COUNT = 7;
// Only the newest days are read on first sight; older rollouts are read once they grow, which keeps startup cheap.
const READ_ON_SIGHT_DAY_COUNT = 2;
const NEWLINE_BYTE = 0x0a;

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

  constructor(private readonly codexHome: string) {}

  async scan(nowMs: number = Date.now()): Promise<LiveSession[]> {
    const daemon = await this.readDaemon();
    const isDaemonAlive = daemon !== undefined && isProcessAlive(daemon.pid);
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
    const { text, consumedBytes } = await readCompleteLines(rolloutPath, readFromByte, sizeBytes);
    const summary = applyRolloutLines(summaryBefore, text);
    const lastGrowthMs = hasGrown ? nowMs : (previous?.lastGrowthMs ?? summary.lastEventMs);
    const tracked: TrackedRollout = { summary, readBytes: readFromByte + consumedBytes, sizeBytes, lastGrowthMs };
    this.rollouts.set(rolloutPath, tracked);
    return tracked;
  }

  private async readDaemon(): Promise<CodexDaemon | undefined> {
    const pidFilePath = path.join(this.codexHome, "app-server-daemon", "daemon.pid");
    const pidFileText = await fs.promises.readFile(pidFilePath, "utf8").catch(() => "");
    return parseDaemonPidFile(pidFileText);
  }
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
