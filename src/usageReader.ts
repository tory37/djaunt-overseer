import { AgyUsageAnswer, askAgyUsage, parseAgyUsage } from "./agyLimits";
import { readClaudeLimits } from "./claudeLimits";
import { CodexLimitsReader } from "./codexLimits";
import { aiUsageAt, MeasuredWindow, MINUTE_MS, UsageGap, UsageReport } from "./usageLimits";

// agy asks Google each time, so it runs less often than the files are read.
const AGY_CHECK_EVERY_MS = 5 * MINUTE_MS;
const AGY_REFRESH_EVERY_MS = MINUTE_MS;

export interface UsageReaderOptions {
  claudeHome: string;
  codexHome: string;
  askAgy?: () => Promise<AgyUsageAnswer>;
  nowMs?: () => number;
}

// Shared by the extension and the host, so it doesn't import vscode. It reads nothing until it is asked.
export class UsageReader {
  private readonly codexReader: CodexLimitsReader;
  private readonly askAgy: () => Promise<AgyUsageAnswer>;
  private readonly nowMs: () => number;
  private claudeWindows: MeasuredWindow[] = [];
  private codexWindows: MeasuredWindow[] = [];
  private agyWindows: MeasuredWindow[] = [];
  private agyGap: UsageGap = "noData";
  private agyAskedAtMs = -Infinity;
  private hasRead = false;
  private filesCheck: Promise<void> = Promise.resolve();
  private agyCheck: Promise<void> | undefined;

  constructor(private readonly options: UsageReaderOptions) {
    this.codexReader = new CodexLimitsReader(options.codexHome);
    this.askAgy = options.askAgy ?? askAgyUsage;
    this.nowMs = options.nowMs ?? Date.now;
  }

  // What is known now: a window that has reset since the last check already shows no number. Undefined before the first check.
  report(): UsageReport | undefined {
    if (!this.hasRead) {
      return undefined;
    }
    const readAtMs = this.nowMs();
    return {
      readAtMs,
      ais: [
        aiUsageAt("claude", this.claudeWindows, "noData", readAtMs),
        aiUsageAt("codex", this.codexWindows, "noData", readAtMs),
        aiUsageAt("agy", this.agyWindows, this.agyGap, readAtMs),
      ],
    };
  }

  async check({ isAskedFor = false } = {}): Promise<UsageReport> {
    const agyMaxAgeMs = isAskedFor ? AGY_REFRESH_EVERY_MS : AGY_CHECK_EVERY_MS;
    // Never joins a read that has begun: it can have missed what was written since.
    this.filesCheck = this.filesCheck.catch(() => undefined).then(() => this.readFiles());
    const agyAgeMs = this.nowMs() - this.agyAskedAtMs;
    if (agyAgeMs >= agyMaxAgeMs || agyAgeMs < 0) {
      this.agyCheck ??= this.readAgy().finally(() => (this.agyCheck = undefined));
    }
    await Promise.all([this.filesCheck, this.agyCheck]);
    this.hasRead = true;
    return this.report() as UsageReport;
  }

  private async readFiles(): Promise<void> {
    const nowMs = this.nowMs();
    [this.claudeWindows, this.codexWindows] = await Promise.all([
      readClaudeLimits(this.options.claudeHome, nowMs),
      this.codexReader.read(nowMs),
    ]);
  }

  // A failed try keeps the last numbers, which show their age.
  private async readAgy(): Promise<void> {
    this.agyAskedAtMs = this.nowMs();
    const answer = await this.askAgy().catch((): AgyUsageAnswer => ({ gap: "failed" }));
    const windows = "output" in answer ? parseAgyUsage(answer.output, this.nowMs()) : undefined;
    if (windows !== undefined) {
      this.agyWindows = windows;
      this.agyGap = "noData";
    } else {
      this.agyGap = "gap" in answer ? answer.gap : "failed";
    }
  }
}

export function isSameUsage(left: UsageReport | undefined, right: UsageReport | undefined): boolean {
  return JSON.stringify(left?.ais) === JSON.stringify(right?.ais);
}
