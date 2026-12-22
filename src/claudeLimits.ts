import * as fs from "fs";
import * as path from "path";
import { OVERSEER_DIR_NAME } from "./claudeHooks";
import { modelNameOf } from "./claudeModels";
import {
  epochSecondsToMs,
  isPlausibleTime,
  jsonObjectOf,
  MAX_USAGE_AGE_MS,
  MeasuredWindow,
  parseJsonObject,
  percentOf,
  SHORT_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES,
  windowKindOf,
} from "./usageLimits";

const LIMITS_DIR_NAME = "limits";
const SESSION_LIMITS_FILE_PATTERN = /^[0-9a-zA-Z-]+\.json$/;
// A script that Claude cut short leaves one behind.
const UNFINISHED_FILE_PATTERN = /^[0-9a-zA-Z-]+(\.context|\.model)?\.json\.\d+$/;
const SESSION_FACT_FILE_PATTERN = /^[0-9a-zA-Z-]+\.(context|model)\.json$/;
const KEPT_FILE_PATTERNS = [SESSION_LIMITS_FILE_PATTERN, UNFINISHED_FILE_PATTERN, SESSION_FACT_FILE_PATTERN];
const MAX_FILE_BYTES = 4 * 1024;
const WINDOW_MINUTES_BY_FIELD = { five_hour: SHORT_WINDOW_MINUTES, seven_day: WEEKLY_WINDOW_MINUTES };

export function claudeLimitsDir(claudeHome: string): string {
  return path.join(claudeHome, OVERSEER_DIR_NAME, LIMITS_DIR_NAME);
}

// One file per session, written by the status line script.
export function parseClaudeLimits(fileText: string): MeasuredWindow[] {
  const limits = parseJsonObject(fileText);
  const measuredAtMs = epochSecondsToMs(limits?.measured_at);
  if (limits === undefined || measuredAtMs === null) {
    return [];
  }
  return Object.entries(WINDOW_MINUTES_BY_FIELD).flatMap(([field, windowMinutes]) => {
    const window = jsonObjectOf(limits[field]);
    const usedPercent = percentOf(window?.used_percentage);
    const resetsAtMs = epochSecondsToMs(window?.resets_at);
    return usedPercent === undefined ? [] : [{ kind: windowKindOf(windowMinutes), windowMinutes, group: null, usedPercent, resetsAtMs, measuredAtMs }];
  });
}

export interface ContextUse {
  // Of what fits before the AI compacts the chat by itself.
  usedPercent: number;
  tokens: number;
}

async function readSessionFact(claudeHome: string, sessionId: string, fact: "context" | "model"): Promise<Record<string, unknown> | undefined> {
  const file = path.join(claudeLimitsDir(claudeHome), `${sessionId}.${fact}.json`);
  return parseJsonObject(await fs.promises.readFile(file, "utf8").catch(() => ""));
}

// Such as "Opus 5.6". Undefined until the session's status line has run.
export async function readClaudeModel(claudeHome: string, sessionId: string): Promise<string | undefined> {
  const model = await readSessionFact(claudeHome, sessionId, "model");
  return typeof model?.id === "string" ? modelNameOf(model.id) : undefined;
}

// Undefined right after a compaction, until Claude's next answer.
export async function readClaudeContext(claudeHome: string, sessionId: string): Promise<ContextUse | undefined> {
  const context = await readSessionFact(claudeHome, sessionId, "context");
  const usedPercent = percentOf(context?.used_percentage);
  return usedPercent === undefined || typeof context?.tokens !== "number" ? undefined : { usedPercent, tokens: context.tokens };
}

// Claude leaves out a window that has just reset, so each window's newest number can come from another session.
export function newestOfEachWindow(windows: MeasuredWindow[]): MeasuredWindow[] {
  const newest = new Map<number, MeasuredWindow>();
  for (const window of windows) {
    if (window.measuredAtMs > (newest.get(window.windowMinutes)?.measuredAtMs ?? -Infinity)) {
      newest.set(window.windowMinutes, window);
    }
  }
  return [...newest.values()].sort((left, right) => left.windowMinutes - right.windowMinutes);
}

// The limits are the account's, so every session measures the same ones.
export async function readClaudeLimits(claudeHome: string, nowMs: number): Promise<MeasuredWindow[]> {
  const limitsDir = claudeLimitsDir(claudeHome);
  const fileNames = await fs.promises.readdir(limitsDir).catch(() => [] as string[]);
  const windows: MeasuredWindow[] = [];
  for (const fileName of fileNames.filter((name) => KEPT_FILE_PATTERNS.some((pattern) => pattern.test(name)))) {
    const filePath = path.join(limitsDir, fileName);
    const stats = await fs.promises.stat(filePath).catch(() => undefined);
    if (stats === undefined || stats.size > MAX_FILE_BYTES) {
      continue;
    }
    if (nowMs - stats.mtimeMs > MAX_USAGE_AGE_MS) {
      await fs.promises.rm(filePath, { force: true }).catch(() => undefined);
      continue;
    }
    if (SESSION_LIMITS_FILE_PATTERN.test(fileName)) {
      windows.push(...parseClaudeLimits(await fs.promises.readFile(filePath, "utf8").catch(() => "")));
    }
  }
  return newestOfEachWindow(windows.filter(({ measuredAtMs }) => isPlausibleTime(measuredAtMs, nowMs)));
}
