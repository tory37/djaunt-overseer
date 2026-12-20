import * as vscode from "vscode";
import { MINUTE_MS, UsageReport } from "./usageLimits";
import { isSameUsage, UsageReader } from "./usageReader";

const CHECK_EVERY_MS = MINUTE_MS;

// The usage data for a view. It reads only while something watches, so it costs nothing at startup or behind a closed view.
export class UsageMonitor implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;
  private checkTimer: NodeJS.Timeout | undefined;
  private watcherCount = 0;
  private lastShown: UsageReport | undefined;
  private isDisposed = false;

  constructor(private readonly reader: UsageReader, private readonly log: vscode.OutputChannel) {}

  // Undefined until the first check is done.
  get usage(): UsageReport | undefined {
    return this.reader.report();
  }

  // Hold this while the view is visible.
  watch(): vscode.Disposable {
    this.watcherCount += 1;
    if (this.watcherCount === 1) {
      void this.check(false);
      this.checkTimer = setInterval(() => void this.check(false), CHECK_EVERY_MS);
    }
    let isWatching = true;
    return new vscode.Disposable(() => {
      if (isWatching) {
        isWatching = false;
        this.watcherCount -= 1;
        this.stopWhenUnwatched();
      }
    });
  }

  // For a refresh button.
  refresh(): Promise<void> {
    return this.check(true);
  }

  private async check(isAskedFor: boolean): Promise<void> {
    try {
      const report = await this.reader.check({ isAskedFor });
      if (!this.isDisposed && !isSameUsage(report, this.lastShown)) {
        this.lastShown = report;
        this.changeEmitter.fire();
      }
    } catch (error) {
      this.log.appendLine(`Usage limits check failed: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }

  private stopWhenUnwatched(): void {
    if (this.watcherCount === 0) {
      clearInterval(this.checkTimer);
    }
  }

  dispose(): void {
    this.isDisposed = true;
    clearInterval(this.checkTimer);
    this.changeEmitter.dispose();
  }
}
