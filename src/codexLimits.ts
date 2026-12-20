import * as fs from "fs";
import * as path from "path";
import { isRolloutFileName, rolloutDayDirs } from "./codexRollout";
import { codexSessionsDir } from "./codexSessions";
import { epochSecondsToMs, isPlausibleTime, jsonObjectOf, MeasuredWindow, parseJsonObject, percentOf, windowKindOf } from "./usageLimits";

const LIMITS_MARKER = '"rate_limits"';
// Codex also writes limits that cover a single model under other ids.
const MAIN_LIMIT_ID = "codex";
// A rollout sits in its first day's folder, so one resumed after a longer time than this is not found.
const SCANNED_DAY_COUNT = 8;
const FIRST_TAIL_BYTES = 64 * 1024;
const TAIL_GROWTH_FACTOR = 8;
const MAX_TAIL_BYTES = 8 * 1024 * 1024;
const NEWLINE_BYTE = 0x0a;

interface ScannedRollout {
  sizeBytes: number;
  // The end of the last whole line, so a line still being written is read again.
  scannedBytes: number;
  windows: MeasuredWindow[] | undefined;
}

// The format is undocumented. Older versions wrote resets_in_seconds instead of resets_at.
function windowOf(value: unknown, measuredAtMs: number): MeasuredWindow | undefined {
  const limit = jsonObjectOf(value);
  const usedPercent = percentOf(limit?.used_percent);
  const windowMinutes = limit?.window_minutes;
  if (limit === undefined || usedPercent === undefined || typeof windowMinutes !== "number" || !(windowMinutes > 0)) {
    return undefined;
  }
  const resetsInMs = typeof limit.resets_in_seconds === "number" ? measuredAtMs + limit.resets_in_seconds * 1000 : null;
  const resetsAtMs = epochSecondsToMs(limit.resets_at) ?? resetsInMs;
  return { kind: windowKindOf(windowMinutes), windowMinutes, group: null, usedPercent, resetsAtMs, measuredAtMs };
}

export function codexLimitsOfLine(line: string): MeasuredWindow[] | undefined {
  if (!line.includes(LIMITS_MARKER)) {
    return undefined;
  }
  const record = parseJsonObject(line);
  const payload = jsonObjectOf(record?.payload);
  const limits = jsonObjectOf(payload?.rate_limits);
  const measuredAtMs = typeof record?.timestamp === "string" ? Date.parse(record.timestamp) : NaN;
  const isMainLimit = (limits?.limit_id ?? MAIN_LIMIT_ID) === MAIN_LIMIT_ID;
  if (record?.type !== "event_msg" || payload?.type !== "token_count" || limits === undefined || !isMainLimit || Number.isNaN(measuredAtMs)) {
    return undefined;
  }
  const windows = [limits.primary, limits.secondary].map((limit) => windowOf(limit, measuredAtMs)).filter((window) => window !== undefined);
  return windows.length > 0 ? windows : undefined;
}

function newestLimitsIn(text: string): MeasuredWindow[] | undefined {
  for (const line of text.split("\n").reverse()) {
    const windows = codexLimitsOfLine(line);
    if (windows !== undefined) {
      return windows;
    }
  }
  return undefined;
}

// Reads back from the end, in growing steps, until it finds limits or reaches what an earlier scan has read.
async function scanNewLines(filePath: string, sizeBytes: number, fromByte: number): Promise<Omit<ScannedRollout, "sizeBytes">> {
  const fileHandle = await fs.promises.open(filePath, "r");
  try {
    let scannedBytes = fromByte;
    for (let tailBytes = FIRST_TAIL_BYTES; ; tailBytes *= TAIL_GROWTH_FACTOR) {
      const startByte = Math.max(fromByte, sizeBytes - Math.min(tailBytes, MAX_TAIL_BYTES));
      const buffer = Buffer.alloc(sizeBytes - startByte);
      const { bytesRead } = await fileHandle.read(buffer, 0, buffer.length, startByte);
      const endOfLines = buffer.subarray(0, bytesRead).lastIndexOf(NEWLINE_BYTE) + 1;
      const startOfLines = startByte === fromByte ? 0 : buffer.indexOf(NEWLINE_BYTE) + 1;
      scannedBytes = Math.max(scannedBytes, endOfLines > 0 ? startByte + endOfLines : fromByte);
      const windows = newestLimitsIn(buffer.subarray(startOfLines, Math.max(startOfLines, endOfLines)).toString("utf8"));
      if (windows !== undefined || startByte === fromByte || tailBytes >= MAX_TAIL_BYTES) {
        return { scannedBytes, windows };
      }
    }
  } finally {
    await fileHandle.close();
  }
}

export class CodexLimitsReader {
  private rollouts = new Map<string, ScannedRollout>();

  constructor(private readonly codexHome: string) {}

  async read(nowMs: number): Promise<MeasuredWindow[]> {
    const scannedRollouts = new Map<string, ScannedRollout>();
    for (const dayDir of rolloutDayDirs(nowMs, SCANNED_DAY_COUNT)) {
      const dayPath = path.join(codexSessionsDir(this.codexHome), ...dayDir.split("/"));
      const fileNames = await fs.promises.readdir(dayPath).catch(() => [] as string[]);
      for (const fileName of fileNames.filter(isRolloutFileName)) {
        const filePath = path.join(dayPath, fileName);
        const scanned = await this.scan(filePath).catch(() => this.rollouts.get(filePath));
        if (scanned !== undefined) {
          scannedRollouts.set(filePath, scanned);
        }
      }
    }
    this.rollouts = scannedRollouts;
    const snapshots = [...scannedRollouts.values()].flatMap(({ windows }) =>
      windows === undefined || !isPlausibleTime(windows[0].measuredAtMs, nowMs) ? [] : [windows],
    );
    return snapshots.reduce((newest, windows) => (windows[0].measuredAtMs > (newest[0]?.measuredAtMs ?? -Infinity) ? windows : newest), []);
  }

  // Size, not mtime, shows growth: Windows can keep the mtime of a file that is still open.
  private async scan(filePath: string): Promise<ScannedRollout> {
    const { size: sizeBytes } = await fs.promises.stat(filePath);
    const previous = this.rollouts.get(filePath);
    if (previous?.sizeBytes === sizeBytes) {
      return previous;
    }
    const known = previous !== undefined && sizeBytes > previous.sizeBytes ? previous : undefined;
    const { scannedBytes, windows } = await scanNewLines(filePath, sizeBytes, known?.scannedBytes ?? 0);
    return { sizeBytes, scannedBytes, windows: windows ?? known?.windows };
  }
}
