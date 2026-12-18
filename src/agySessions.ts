import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  AgyProcessLog,
  AgyTranscriptSummary,
  agyLiveSession,
  applyProcessLogLines,
  applyTranscriptLines,
  conversationFolders,
  emptyAgyProcessLog,
  emptyAgyTranscriptSummary,
  isAgyConversationId,
} from "./agyTranscript";
import { readCompleteLines } from "./codexSessions";
import { LiveSession } from "./liveParse";

const LOCK_FILE_SUFFIX = ".lock";
const PROCESS_LOG_PATTERN = /^cli-(\d{4})(\d{2})(\d{2})_\d{6}\.log$/;
// A conversation reopened after this long starts a new process log, so older logs can't hold its folder.
const PROCESS_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const LARGE_TRANSCRIPT_BYTES = 1024 * 1024;
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const LOCKED_REGION_ERROR_CODE = "EBUSY";

// true: held; false: free or missing; undefined: this platform can't tell.
export type PresenceCheck = (lockPath: string) => Promise<boolean | undefined>;

interface TrackedFile<T> {
  parsed: T;
  readBytes: number;
  sizeBytes: number;
  lastGrowthMs: number | undefined;
}

export function defaultAgyHome(): string {
  return path.join(os.homedir(), ".gemini", "antigravity-cli");
}

export function agyBrainDir(agyHome: string): string {
  return path.join(agyHome, "brain");
}

// agy locks the file's first byte while the conversation is open, so a read there fails; opening never does.
// The check only reads, so it never takes the lock from agy.
export async function isPresenceHeldOnWindows(lockPath: string): Promise<boolean | undefined> {
  const fileHandle = await fs.promises.open(lockPath, "r").catch(() => undefined);
  if (fileHandle === undefined) {
    return false;
  }
  try {
    await fileHandle.read(Buffer.alloc(1), 0, 1, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === LOCKED_REGION_ERROR_CODE ? true : undefined;
  } finally {
    await fileHandle.close();
  }
}

function defaultPresenceCheck(platform: NodeJS.Platform): PresenceCheck {
  return platform === "win32" ? isPresenceHeldOnWindows : async () => undefined;
}

export class AgySessionScanner {
  private readonly transcripts = new Map<string, TrackedFile<AgyTranscriptSummary>>();
  private readonly processLogs = new Map<string, TrackedFile<AgyProcessLog>>();

  constructor(
    private readonly agyHome: string,
    private readonly isPresenceHeld: PresenceCheck = defaultPresenceCheck(process.platform),
  ) {}

  async scan(nowMs: number = Date.now()): Promise<LiveSession[]> {
    const lockFileNames = await fs.promises.readdir(path.join(this.agyHome, "presence")).catch(() => [] as string[]);
    const openConversations: { conversationId: string; isPresenceHeld: boolean | undefined }[] = [];
    for (const lockFileName of lockFileNames.filter((fileName) => fileName.endsWith(LOCK_FILE_SUFFIX))) {
      const conversationId = lockFileName.slice(0, -LOCK_FILE_SUFFIX.length).toLowerCase();
      if (!isAgyConversationId(conversationId)) {
        continue;
      }
      const isPresenceHeld = await this.isPresenceHeld(path.join(this.agyHome, "presence", lockFileName));
      if (isPresenceHeld !== false) {
        openConversations.push({ conversationId, isPresenceHeld });
      }
    }
    const folders = openConversations.length === 0 ? new Map() : await this.readConversationFolders(nowMs);
    const liveSessions: LiveSession[] = [];
    const seenIds = new Set<string>();
    for (const { conversationId, isPresenceHeld } of openConversations) {
      seenIds.add(conversationId);
      const tracked = await this.trackTranscript(conversationId, nowMs);
      if (tracked === undefined) {
        continue;
      }
      const folder = folders.get(conversationId) ?? { cwd: undefined, isPrintMode: false };
      const liveSession = agyLiveSession(tracked.parsed, folder, { isPresenceHeld, lastGrowthMs: tracked.lastGrowthMs, nowMs });
      if (liveSession !== undefined) {
        liveSessions.push(liveSession);
      }
    }
    for (const closedId of [...this.transcripts.keys()].filter((conversationId) => !seenIds.has(conversationId))) {
      this.transcripts.delete(closedId);
    }
    return liveSessions;
  }

  // File size, not mtime, is the growth signal: Windows keeps a growing file's mtime at its creation time.
  private async trackTranscript(conversationId: string, nowMs: number): Promise<TrackedFile<AgyTranscriptSummary> | undefined> {
    const transcriptPath = path.join(agyBrainDir(this.agyHome), conversationId, ".system_generated", "logs", "transcript.jsonl");
    return this.trackFile(this.transcripts, conversationId, transcriptPath, nowMs, {
      empty: () => emptyAgyTranscriptSummary(conversationId),
      apply: applyTranscriptLines,
      lastEventMs: (summary) => summary.lastEventMs,
    });
  }

  private async readConversationFolders(nowMs: number): Promise<Map<string, { cwd: string | undefined; isPrintMode: boolean }>> {
    const logDir = path.join(this.agyHome, "log");
    const logFileNames = (await fs.promises.readdir(logDir).catch(() => [] as string[]))
      .filter((fileName) => isRecentProcessLog(fileName, nowMs))
      .sort();
    const processLogs: AgyProcessLog[] = [];
    for (const logFileName of logFileNames) {
      const tracked = await this.trackFile(this.processLogs, logFileName, path.join(logDir, logFileName), nowMs, {
        empty: emptyAgyProcessLog,
        apply: applyProcessLogLines,
        lastEventMs: () => undefined,
      });
      if (tracked !== undefined) {
        processLogs.push(tracked.parsed);
      }
    }
    for (const oldLogName of [...this.processLogs.keys()].filter((logFileName) => !logFileNames.includes(logFileName))) {
      this.processLogs.delete(oldLogName);
    }
    return conversationFolders(processLogs);
  }

  // Reads only the lines added since the last scan; a file that shrank was rewritten, so it is read again from the start.
  private async trackFile<T>(
    trackedFiles: Map<string, TrackedFile<T>>,
    key: string,
    filePath: string,
    nowMs: number,
    parser: { empty: () => T; apply: (parsed: T, text: string) => T; lastEventMs: (parsed: T) => number | undefined },
  ): Promise<TrackedFile<T> | undefined> {
    const sizeBytes = await fs.promises.stat(filePath).then((stats) => stats.size).catch(() => undefined);
    if (sizeBytes === undefined) {
      return undefined;
    }
    const previous = trackedFiles.get(key);
    if (previous !== undefined && sizeBytes === previous.sizeBytes) {
      return previous;
    }
    const wasRewritten = previous !== undefined && sizeBytes < previous.readBytes;
    const startFrom = wasRewritten ? undefined : previous;
    const isLargeFirstRead = startFrom === undefined && sizeBytes > LARGE_TRANSCRIPT_BYTES;
    const readFromByte = startFrom?.readBytes ?? (isLargeFirstRead ? sizeBytes - TRANSCRIPT_TAIL_BYTES : 0);
    const { text, consumedBytes } = await readCompleteLines(filePath, readFromByte, sizeBytes);
    const parsed = parser.apply(startFrom?.parsed ?? parser.empty(), text);
    const hasGrown = previous !== undefined && sizeBytes > previous.sizeBytes;
    const lastGrowthMs = hasGrown ? nowMs : (previous?.lastGrowthMs ?? parser.lastEventMs(parsed));
    const tracked: TrackedFile<T> = { parsed, readBytes: readFromByte + consumedBytes, sizeBytes, lastGrowthMs };
    trackedFiles.set(key, tracked);
    return tracked;
  }
}

function isRecentProcessLog(fileName: string, nowMs: number): boolean {
  const match = PROCESS_LOG_PATTERN.exec(fileName);
  if (match === null) {
    return false;
  }
  const logDayMs = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  return nowMs - logDayMs < PROCESS_LOG_MAX_AGE_MS;
}
