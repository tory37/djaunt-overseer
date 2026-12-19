import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutputChannel } from "vscode";
import { UsageReport } from "../../src/usageLimits";
import { UsageMonitor } from "../../src/usageMonitor";
import { UsageReader } from "../../src/usageReader";

let usedPercent = 10;
let checks: boolean[];
let logLines: string[];
let monitor: UsageMonitor;

function report(): UsageReport {
  const window = { kind: "short" as const, windowMinutes: 300, group: null, usedPercent, resetsAtMs: null, measuredAtMs: 1 };
  return { readAtMs: Date.now(), ais: [{ ai: "claude", windows: [window], unavailable: null }] };
}

const reader = {
  report,
  check: async ({ isAskedFor }: { isAskedFor: boolean }) => {
    checks.push(isAskedFor);
    if (usedPercent < 0) {
      throw new TypeError("/private/path");
    }
    return report();
  },
} as unknown as UsageReader;

beforeEach(() => {
  vi.useFakeTimers();
  usedPercent = 10;
  checks = [];
  logLines = [];
  monitor = new UsageMonitor(reader, { appendLine: (line: string) => logLines.push(line) } as unknown as OutputChannel);
});

afterEach(() => {
  monitor.dispose();
  vi.useRealTimers();
});

describe("the usage monitor", () => {
  it("reads nothing at startup, then once a minute while any view watches", async () => {
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(checks).toEqual([]);
    const [first, second] = [monitor.watch(), monitor.watch()];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checks).toEqual([false, false]);
    first.dispose();
    first.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checks).toHaveLength(3);
    second.dispose();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(checks).toHaveLength(3);
  });

  it("tells a view only about changes, and refreshes when asked", async () => {
    const onChange = vi.fn();
    monitor.onDidChange(onChange);
    await monitor.refresh();
    await monitor.refresh();
    expect(checks).toEqual([true, true]);
    expect(onChange).toHaveBeenCalledTimes(1);
    usedPercent = 11;
    await monitor.refresh();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(monitor.usage?.ais[0].windows[0].usedPercent).toBe(11);
  });

  it("logs a failed check without its message, which can hold a path", async () => {
    usedPercent = -1;
    await monitor.refresh();
    expect(logLines).toEqual(["Usage limits check failed: TypeError"]);
  });
});
