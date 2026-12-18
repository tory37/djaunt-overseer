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
const CLOSED_OLD_LOCK_RECHECK_MS = 5 * 60_000;
const LARGE_FILE_BYTES = 1024 * 1024;
const LARGE_FILE_TAIL_BYTES = 512 * 1024;
const PROCESS_LOG_HEAD_BYTES = 64 * 1024;
const LOCKED_REGION_ERROR_CODE = "EBUSY";
const MISSING_FILE_ERROR_CODE = "ENOENT";

// unreadable: the check failed for another reason, so the last known state stands; unsupported: this platform can't tell.
export type PresenceState = "held" | "free" | "unreadable" | "unsupported";
export type PresenceCheck = (lockPath: string) => Promise<PresenceState>;
type ConversationAge = "recent" | "old" | "skip";

const PRESENCE_HELD_BY_STATE: Record<Exclude<PresenceState, "unreadable">, boolean | undefined> = {
  held: true,
  free: false,
  unsupported: undefined,
};

interface TrackedFile<T> {
  parsed: T;
  readBytes: number;
  sizeBytes: number;
  lastGrowthMs: number | undefined;
}

interface FileParser<T> {
  empty: () => T;
  apply: (parsed: T, text: string) => T;
  lastEventMs: (parsed: T) => number | undefined;
  // A process log names its folder near the top, so a large one is read from its head as well as its tail.
  readsHead: boolean;
}

export function defaultAgyHome(): string {
  return path.join(os.homedir(), ".gemini", "antigravity-cli");
}

export function agyBrainDir(agyHome: string): string {
  return path.join(agyHome, "brain");
}

export function agyPresenceDir(agyHome: string): string {
  return path.join(agyHome, "presence");
}

async function readLockFirstByte(lockPath: string): Promise<void> {
  const fileHandle = await fs.promises.open(lockPath, "r");
  try {
    await fileHandle.read(Buffer.alloc(1), 0, 1, 0);
  } finally {
    await fileHandle.close();
  }
}

// agy locks the file's first byte while the conversation is open, so a read there fails with EBUSY; opening never does.
// The check only reads, so it never takes the lock from agy.
export async function presenceStateOnWindows(
  lockPath: string,
  readFirstByte: (lockPath: string) => Promise<void> = readLockFirstByte,
): Promise<PresenceState> {
  try {
    await readFirstByte(lockPath);
    return "free";
  } catch (error) {
    const errorCode = (error as NodeJS.ErrnoException).code;
    if (errorCode === LOCKED_REGION_ERROR_CODE) {
      return "held";
    }
    return errorCode === MISSING_FILE_ERROR_CODE ? "free" : "unreadable";
  }
}

function defaultPresenceCheck(platform: NodeJS.Platform): PresenceCheck {
  return platform === "win32" ? (lockPath) => presenceStateOnWindows(lockPath) : async () => "unsupported";
}

export class AgySessionScanner {
  private readonly transcripts = new Map<string, TrackedFile<AgyTranscriptSummary>>();
  private readonly processLogs = new Map<string, TrackedFile<AgyProcessLog>>();
  private readonly lastPresenceHeld = new Map<string, boolean | undefined>();
  private readonly closedOldLockCheckedAtMs = new Map<string, number>();

  constructor(
    private readonly agyHome: string,
    private readonly presenceState: PresenceCheck = defaultPresenceCheck(process.platform),
  ) {}

  async scan(nowMs: number = Date.now()): Promise<LiveSession[]> {
    const lockFileNames = await fs.promises.readdir(agyPresenceDir(this.agyHome)).catch(() => [] as string[]);
    const lockedIds = lockFileNames
      .filter((fileName) => fileName.endsWith(LOCK_FILE_SUFFIX))
      .map((fileName) => fileName.slice(0, -LOCK_FILE_SUFFIX.length).toLowerCase())
      .filter(isAgyConversationId);
    const folders = lockedIds.length === 0 ? new Map() : await this.readConversationFolders(nowMs);
    const openConversations: { conversationId: string; isPresenceHeld: boolean | undefined }[] = [];
    for (const conversationId of lockedIds) {
      const conversationAge = await this.conversationAge(conversationId, folders, nowMs);
      if (conversationAge === "skip") {
        continue;
      }
      const isPresenceHeld = await this.checkPresence(conversationId);
      // An old lock shows only when it reads held, so a platform that can't read locks never lists every old conversation.
      const isOpen = conversationAge === "recent" ? isPresenceHeld !== false : isPresenceHeld === true;
      if (conversationAge === "old" && !isOpen) {
        this.closedOldLockCheckedAtMs.set(conversationId, nowMs);
      }
      if (isOpen) {
        openConversations.push({ conversationId, isPresenceHeld });
      }
    }
    const lockedIdSet = new Set(lockedIds);
    for (const removedId of [...this.closedOldLockCheckedAtMs.keys()].filter((conversationId) => !lockedIdSet.has(conversationId))) {
      this.closedOldLockCheckedAtMs.delete(removedId);
    }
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
    for (const closedId of [...this.lastPresenceHeld.keys()].filter((conversationId) => !seenIds.has(conversationId))) {
      this.lastPresenceHeld.delete(closedId);
    }
    return liveSessions;
  }

  private async checkPresence(conversationId: string): Promise<boolean | undefined> {
    const presenceState = await this.presenceState(path.join(agyPresenceDir(this.agyHome), `${conversationId}${LOCK_FILE_SUFFIX}`));
    if (presenceState === "unreadable") {
      return this.lastPresenceHeld.get(conversationId);
    }
    const isPresenceHeld = PRESENCE_HELD_BY_STATE[presenceState];
    this.lastPresenceHeld.set(conversationId, isPresenceHeld);
    return isPresenceHeld;
  }

  // Lock files outlive their conversations, so a lock that is neither a known row nor recently active is checked only
  // now and then once it reads closed. Windows keeps a growing transcript's mtime, so a long-open one still looks old.
  private async conversationAge(conversationId: string, folders: Map<string, unknown>, nowMs: number): Promise<ConversationAge> {
    if (this.transcripts.has(conversationId) || folders.has(conversationId)) {
      return "recent";
    }
    const closedCheckedAtMs = this.closedOldLockCheckedAtMs.get(conversationId);
    if (closedCheckedAtMs !== undefined && nowMs - closedCheckedAtMs < CLOSED_OLD_LOCK_RECHECK_MS) {
      return "skip";
    }
    const transcriptModifiedMs = await fs.promises
      .stat(this.transcriptPath(conversationId))
      .then((stats) => stats.mtimeMs)
      .catch(() => undefined);
    if (transcriptModifiedMs === undefined) {
      return "skip";
    }
    return nowMs - transcriptModifiedMs < PROCESS_LOG_MAX_AGE_MS ? "recent" : "old";
  }

  private transcriptPath(conversationId: string): string {
    return path.join(agyBrainDir(this.agyHome), conversationId, ".system_generated", "logs", "transcript.jsonl");
  }

  // File size, not mtime, is the growth signal: Windows keeps a growing file's mtime at its creation time.
  private async trackTranscript(conversationId: string, nowMs: number): Promise<TrackedFile<AgyTranscriptSummary> | undefined> {
    return this.trackFile(this.transcripts, conversationId, this.transcriptPath(conversationId), nowMs, {
      empty: () => emptyAgyTranscriptSummary(conversationId),
      apply: applyTranscriptLines,
      lastEventMs: (summary) => summary.lastEventMs,
      readsHead: false,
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
        readsHead: true,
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
    parser: FileParser<T>,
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
    const isLargeFirstRead = startFrom === undefined && sizeBytes > LARGE_FILE_BYTES;
    const readFromByte = startFrom?.readBytes ?? (isLargeFirstRead ? sizeBytes - LARGE_FILE_TAIL_BYTES : 0);
    const headText = isLargeFirstRead && parser.readsHead ? (await readCompleteLines(filePath, 0, PROCESS_LOG_HEAD_BYTES)).text : "";
    const { text, consumedBytes } = await readCompleteLines(filePath, readFromByte, sizeBytes);
    const parsed = parser.apply(startFrom?.parsed ?? parser.empty(), headText + text);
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
