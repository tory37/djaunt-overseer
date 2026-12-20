import { execFile } from "child_process";
import * as os from "os";
import { resolveAgyBinary } from "./cliBinaries";
import { jsonObjectOf, MeasuredWindow, parseJsonObject, percentOf, UsageGap, windowKindOf } from "./usageLimits";

const USAGE_ARGS = ["usage", "--json"];
// An older agy has no usage command and could take the word for a prompt.
const FIRST_VERSION_WITH_USAGE = [1, 5, 22];
const COMMAND_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MINUTES_BY_UNIT: Record<string, number> = { h: 60, d: 24 * 60 };
const WEEKLY_WINDOW_NAME = "weekly";

export type AgyUsageAnswer = { output: string } | { gap: UsageGap };
export type RunAgy = (binary: string, args: string[]) => Promise<string>;

function windowMinutesOf(windowName: unknown): number | undefined {
  if (windowName === WEEKLY_WINDOW_NAME) {
    return 7 * MINUTES_BY_UNIT.d;
  }
  const [, count, unit] = /^(\d+)([hd])$/.exec(String(windowName)) ?? [];
  return count === undefined ? undefined : Number(count) * MINUTES_BY_UNIT[unit];
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// Google documents the command but not its fields. Undefined means this is not the answer we know.
export function parseAgyUsage(output: string, measuredAtMs: number): MeasuredWindow[] | undefined {
  const command = jsonObjectOf(parseJsonObject(output.trim())?.command);
  const groups = jsonObjectOf(command?.data)?.groups;
  if (!Array.isArray(groups)) {
    return undefined;
  }
  return groups.map(jsonObjectOf).flatMap((group) =>
    arrayOf(group?.buckets).map(jsonObjectOf).flatMap((bucket): MeasuredWindow[] => {
      const remaining = bucket?.remaining_fraction;
      const usedPercent = typeof remaining === "number" && remaining >= 0 && remaining <= 1 ? percentOf((1 - remaining) * 100) : undefined;
      const windowMinutes = windowMinutesOf(bucket?.window);
      if (usedPercent === undefined || windowMinutes === undefined || bucket?.disabled === true) {
        return [];
      }
      const resetsAtMs = typeof bucket?.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
      return [
        {
          kind: windowKindOf(windowMinutes),
          windowMinutes,
          group: typeof group?.name === "string" ? group.name : null,
          usedPercent,
          resetsAtMs: Number.isNaN(resetsAtMs) ? null : resetsAtMs,
          measuredAtMs,
        },
      ];
    }),
  );
}

export function hasUsageCommand(versionOutput: string): boolean {
  const version = /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput)?.slice(1).map(Number);
  const differingPart = version?.findIndex((part, index) => part !== FIRST_VERSION_WITH_USAGE[index]) ?? -1;
  return version !== undefined && (differingPart === -1 || version[differingPart] > FIRST_VERSION_WITH_USAGE[differingPart]);
}

function runAgy(binary: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const options = { cwd: os.homedir(), timeout: COMMAND_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true };
    const agy = execFile(binary, args, options, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    // With nothing to read, it can't wait for an answer.
    agy.stdin?.end();
  });
}

export async function askAgyUsage(
  findBinary: () => Promise<string | undefined> = resolveAgyBinary,
  run: RunAgy = runAgy,
): Promise<AgyUsageAnswer> {
  const binary = await findBinary().catch(() => undefined);
  if (binary === undefined) {
    return { gap: "notInstalled" };
  }
  try {
    return hasUsageCommand(await run(binary, ["--version"])) ? { output: await run(binary, USAGE_ARGS) } : { gap: "tooOld" };
  } catch {
    return { gap: "failed" };
  }
}
