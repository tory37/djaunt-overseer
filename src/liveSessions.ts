import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { LiveSession, LiveStatus, parseAgentsJson, sessionFileShowsBackgroundShell, turnStatus } from "./liveParse";
import { CodexSessionScanner, codexSessionsDir } from "./codexSessions";
import { executableNames, loginShellLookupCommand, resolveLoginShell } from "./loginShell";

const POLL_INTERVAL_MS = 15_000;
const WATCH_DEBOUNCE_MS = 300;
const COMMAND_TIMEOUT_MS = 10_000;

export class LiveSessionMonitor implements vscode.Disposable {
  private liveSessions = new Map<string, LiveSession>();
  private claudeBinary: string | undefined;
  private claudeSessions = new Map<string, LiveSession>();
  private codexSessions: LiveSession[] = [];
  private refreshInFlight: Promise<Map<string, LiveSession>> | undefined;
  private codexScanInFlight: Promise<LiveSession[]> | undefined;
  private isCodexRescanNeeded = false;
  private hasCompletedCodexScan = false;
  private readonly sessionsDirWatcher: fs.FSWatcher | undefined;
  private codexSessionsDirWatcher: fs.FSWatcher | undefined;
  private hasLoggedCodexWatchFailure = false;
  private isDisposed = false;
  private watchDebounceTimer: NodeJS.Timeout | undefined;
  private codexWatchDebounceTimer: NodeJS.Timeout | undefined;
  private readonly pollTimer: NodeJS.Timeout;
  private readonly sessionsDir: string;
  private readonly codexSessionsDir: string;
  private readonly codexScanner: CodexSessionScanner;
  private readonly runClaudeAgents: () => Promise<string>;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    claudeHome: string,
    codexHome: string,
    private readonly log: vscode.OutputChannel,
    runClaudeAgents?: () => Promise<string>,
    codexScanner: CodexSessionScanner = new CodexSessionScanner(codexHome),
  ) {
    this.runClaudeAgents = runClaudeAgents ?? (() => this.runClaude(["agents", "--json"]));
    this.sessionsDir = path.join(claudeHome, "sessions");
    this.codexSessionsDir = codexSessionsDir(codexHome);
    this.codexScanner = codexScanner;
    this.pollTimer = setInterval(() => void this.refresh(), POLL_INTERVAL_MS);
    this.sessionsDirWatcher = this.watchSessionsDir();
    this.watchCodexSessionsDir();
  }

  get(sessionId: string): LiveSession | undefined {
    return this.liveSessions.get(sessionId);
  }

  all(): LiveSession[] {
    return [...this.liveSessions.values()];
  }

  statuses(): Map<string, LiveStatus> {
    return new Map([...this.liveSessions].map(([sessionId, liveSession]) => [sessionId, liveSession.status]));
  }

  turnStatuses(): Map<string, LiveStatus> {
    return new Map([...this.liveSessions].map(([sessionId, liveSession]) => [sessionId, turnStatus(liveSession)]));
  }

  refresh(): Promise<Map<string, LiveSession>> {
    this.refreshInFlight ??= this.runRefresh().finally(() => {
      this.refreshInFlight = undefined;
    });
    return this.refreshInFlight;
  }

  // A Codex rollout change says nothing about Claude, so it rescans Codex only and keeps the last Claude sessions.
  async refreshCodex(): Promise<Map<string, LiveSession>> {
    await this.updateCodexSessions();
    return this.publish();
  }

  hasScannedCodex(): boolean {
    return this.hasCompletedCodexScan;
  }

  // A missing or failing claude CLI keeps the last Claude sessions, so Codex rows still update.
  private async runRefresh(): Promise<Map<string, LiveSession>> {
    if (this.codexSessionsDirWatcher === undefined && !this.isDisposed) {
      this.watchCodexSessionsDir();
    }
    const [claudeResult] = await Promise.allSettled([this.readClaudeSessions(), this.updateCodexSessions()]);
    if (claudeResult.status === "fulfilled") {
      this.claudeSessions = claudeResult.value;
    } else {
      this.log.appendLine(`Live session refresh failed: ${String(claudeResult.reason)}`);
    }
    return this.publish();
  }

  // Scans finish in the order they start, so storing each result as it lands never puts an older list over a newer one.
  private async updateCodexSessions(): Promise<void> {
    this.codexSessions = await this.scanCodexSessions();
  }

  private async readClaudeSessions(): Promise<Map<string, LiveSession>> {
    const claudeSessions = parseAgentsJson(await this.runClaudeAgents());
    await this.markBackgroundShells(claudeSessions);
    return claudeSessions;
  }

  // A rollout grows on every Codex event, so fresh activity times are kept without firing a change for each one.
  private publish(): Map<string, LiveSession> {
    const refreshedSessions = new Map(this.claudeSessions);
    for (const codexSession of this.codexSessions) {
      refreshedSessions.set(codexSession.sessionId, codexSession);
    }
    const hasChanged = !sameLiveSessions(this.liveSessions, refreshedSessions);
    this.liveSessions = refreshedSessions;
    if (hasChanged) {
      this.changeEmitter.fire();
    }
    return this.liveSessions;
  }

  // A scan already running may have read the rollouts before the write that asked for this one, so it runs once more after.
  // A failed scan keeps the last Codex sessions, so one bad read doesn't drop every Codex row.
  private scanCodexSessions(): Promise<LiveSession[]> {
    if (this.codexScanInFlight !== undefined) {
      this.isCodexRescanNeeded = true;
      return this.codexScanInFlight;
    }
    this.codexScanInFlight = (async () => {
      let codexSessions = this.codexSessions;
      do {
        this.isCodexRescanNeeded = false;
        try {
          codexSessions = await this.codexScanner.scan();
          this.hasCompletedCodexScan = true;
        } catch (error) {
          this.log.appendLine(`Codex session scan failed: ${String(error)}`);
        }
      } while (this.isCodexRescanNeeded && !this.isDisposed);
      return codexSessions;
    })().finally(() => {
      this.codexScanInFlight = undefined;
    });
    return this.codexScanInFlight;
  }

  // An idle session can hold a background shell too, so every session's file is read; only a busy one counts as waiting.
  private async markBackgroundShells(liveSessions: Map<string, LiveSession>): Promise<void> {
    const sessionsWithPid = [...liveSessions.values()].filter((liveSession) => liveSession.pid !== undefined);
    await Promise.all(
      sessionsWithPid.map(async (liveSession) => {
        const sessionFileText = await fs.promises
          .readFile(path.join(this.sessionsDir, `${liveSession.pid}.json`), "utf8")
          .catch(() => "");
        liveSession.hasBackgroundShell = sessionFileShowsBackgroundShell(sessionFileText);
        liveSession.isWaitingWithBackgroundShell = liveSession.status === "busy" && liveSession.hasBackgroundShell;
      }),
    );
  }

  // Claude rewrites sessions/<pid>.json on every busy/idle flip, so the directory is a cheap change signal.
  private watchSessionsDir(): fs.FSWatcher | undefined {
    try {
      return fs.watch(this.sessionsDir, { recursive: false }, () => {
        clearTimeout(this.watchDebounceTimer);
        this.watchDebounceTimer = setTimeout(() => void this.refresh(), WATCH_DEBOUNCE_MS);
      });
    } catch (error) {
      this.log.appendLine(`Can't watch ${this.sessionsDir}, polling only: ${String(error)}`);
      return undefined;
    }
  }

  // Codex appends to rollouts in dated subfolders as it works, so the whole tree is the change signal.
  // The folder may not exist until Codex first runs, so each poll tries again while there is no watcher.
  private watchCodexSessionsDir(): void {
    try {
      const watcher = fs.watch(this.codexSessionsDir, { recursive: true }, () => {
        clearTimeout(this.codexWatchDebounceTimer);
        this.codexWatchDebounceTimer = setTimeout(() => void this.refreshCodex(), WATCH_DEBOUNCE_MS);
      });
      watcher.on("error", (error) => {
        this.log.appendLine(`Watch on ${this.codexSessionsDir} failed, polling until it can watch again: ${String(error)}`);
        watcher.close();
        if (this.codexSessionsDirWatcher === watcher) {
          this.codexSessionsDirWatcher = undefined;
        }
      });
      this.codexSessionsDirWatcher = watcher;
      this.hasLoggedCodexWatchFailure = false;
    } catch (error) {
      if (!this.hasLoggedCodexWatchFailure) {
        this.log.appendLine(`Can't watch ${this.codexSessionsDir} yet, polling only: ${String(error)}`);
        this.hasLoggedCodexWatchFailure = true;
      }
    }
  }

  private async runClaude(claudeArgs: string[]): Promise<string> {
    this.claudeBinary ??= await resolveClaudeBinary();
    return execFileText(this.claudeBinary, claudeArgs);
  }

  dispose(): void {
    clearInterval(this.pollTimer);
    clearTimeout(this.watchDebounceTimer);
    clearTimeout(this.codexWatchDebounceTimer);
    this.isDisposed = true;
    this.sessionsDirWatcher?.close();
    this.codexSessionsDirWatcher?.close();
    this.changeEmitter.dispose();
  }
}

export function resolveClaudeBinary(): Promise<string> {
  return resolveCliBinary("claude");
}

// VS Code's own PATH can miss version-manager installs like nvm, so ask the user's login shell.
export async function resolveCliBinary(binaryName: string): Promise<string> {
  const pathMatch = await findOnPath(binaryName);
  if (pathMatch !== undefined) {
    // Windows cannot run a bare "claude" without its extension, so it gets the full path.
    return process.platform === "win32" ? pathMatch : binaryName;
  }
  const userShell = resolveLoginShell(process.platform, process.env, fs.existsSync);
  if (userShell === undefined) {
    throw new Error(`${binaryName} not found on PATH, and Git Bash is not installed to look further`);
  }
  const resolvedPath = (await execFileText(userShell, ["-l", "-i", "-c", loginShellLookupCommand(binaryName, process.platform)]))
    .trim()
    .split(/\r?\n/)
    .pop();
  if (!resolvedPath) {
    throw new Error(`${binaryName} not found on PATH or in the login shell`);
  }
  return resolvedPath;
}

async function findOnPath(binaryName: string): Promise<string | undefined> {
  const pathDirectories = (process.env.PATH ?? "").split(path.delimiter).filter((directory) => directory !== "");
  const fileNames = executableNames(binaryName, process.platform, process.env);
  for (const directory of pathDirectories) {
    for (const fileName of fileNames) {
      const candidate = path.join(directory, fileName);
      const isExecutable = await fs.promises
        .access(candidate, fs.constants.X_OK)
        .then(() => true)
        .catch(() => false);
      if (isExecutable) {
        return candidate;
      }
    }
  }
  return undefined;
}

function execFileText(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });
}

function sameLiveSessions(left: Map<string, LiveSession>, right: Map<string, LiveSession>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [sessionId, leftSession] of left) {
    const rightSession = right.get(sessionId);
    if (rightSession === undefined || rightSession.status !== leftSession.status ||
      rightSession.isWaitingWithBackgroundShell !== leftSession.isWaitingWithBackgroundShell ||
      rightSession.hasBackgroundShell !== leftSession.hasBackgroundShell ||
      rightSession.pid !== leftSession.pid ||
      rightSession.model !== leftSession.model ||
      rightSession.processCount !== leftSession.processCount) {
      return false;
    }
  }
  return true;
}
