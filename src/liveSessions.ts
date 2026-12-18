import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { LiveSession, LiveStatus, parseAgentsJson, sessionFileShowsBackgroundShell, turnStatus } from "./liveParse";
import { agyBrainDir, agyPresenceDir, AgySessionScanner } from "./agySessions";
import { CodexSessionScanner, codexSessionsDir } from "./codexSessions";
import { executableNames, loginShellLookupCommand, resolveLoginShell } from "./loginShell";

const POLL_INTERVAL_MS = 15_000;
const WATCH_DEBOUNCE_MS = 300;
const COMMAND_TIMEOUT_MS = 10_000;

interface SessionScanner {
  scan(): Promise<LiveSession[]>;
}

interface WatchedDir {
  dir: string;
  isRecursive: boolean;
}

// Another AI's session files, scanned on their own: a change there says nothing about Claude or the other AIs.
class CliSessionSource implements vscode.Disposable {
  sessions: LiveSession[] = [];
  hasCompletedScan = false;
  private scanInFlight: Promise<LiveSession[]> | undefined;
  private isRescanNeeded = false;
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly dirsWithLoggedWatchFailure = new Set<string>();
  private watchDebounceTimer: NodeJS.Timeout | undefined;
  private isDisposed = false;

  constructor(
    private readonly cliName: string,
    private readonly scanner: SessionScanner,
    private readonly watchedDirs: readonly WatchedDir[],
    private readonly log: vscode.OutputChannel,
    private readonly onWatchedChange: () => void,
  ) {
    this.watchMissing();
  }

  // Scans finish in the order they start, so storing each result as it lands never puts an older list over a newer one.
  async update(): Promise<void> {
    if (!this.isDisposed) {
      this.watchMissing();
    }
    this.sessions = await this.scan();
  }

  // A scan already running may have read the files before the write that asked for this one, so it runs once more after.
  // A failed scan keeps the last sessions, so one bad read doesn't drop every row.
  private scan(): Promise<LiveSession[]> {
    if (this.scanInFlight !== undefined) {
      this.isRescanNeeded = true;
      return this.scanInFlight;
    }
    this.scanInFlight = (async () => {
      let sessions = this.sessions;
      do {
        this.isRescanNeeded = false;
        try {
          sessions = await this.scanner.scan();
          this.hasCompletedScan = true;
        } catch (error) {
          this.log.appendLine(`${this.cliName} session scan failed: ${String(error)}`);
        }
      } while (this.isRescanNeeded && !this.isDisposed);
      return sessions;
    })().finally(() => {
      this.scanInFlight = undefined;
    });
    return this.scanInFlight;
  }

  // A folder may not exist until the CLI first runs, so each poll tries again while it has no watcher.
  private watchMissing(): void {
    for (const watchedDir of this.watchedDirs.filter(({ dir }) => !this.watchers.has(dir))) {
      this.watch(watchedDir);
    }
  }

  private watch({ dir, isRecursive }: WatchedDir): void {
    try {
      const watcher = fs.watch(dir, { recursive: isRecursive }, () => {
        clearTimeout(this.watchDebounceTimer);
        this.watchDebounceTimer = setTimeout(this.onWatchedChange, WATCH_DEBOUNCE_MS);
      });
      watcher.on("error", (error) => {
        this.log.appendLine(`Watch on ${dir} failed, polling until it can watch again: ${String(error)}`);
        watcher.close();
        if (this.watchers.get(dir) === watcher) {
          this.watchers.delete(dir);
        }
      });
      this.watchers.set(dir, watcher);
      this.dirsWithLoggedWatchFailure.delete(dir);
    } catch (error) {
      if (!this.dirsWithLoggedWatchFailure.has(dir)) {
        this.log.appendLine(`Can't watch ${dir} yet, polling only: ${String(error)}`);
        this.dirsWithLoggedWatchFailure.add(dir);
      }
    }
  }

  dispose(): void {
    clearTimeout(this.watchDebounceTimer);
    this.isDisposed = true;
    this.watchers.forEach((watcher) => watcher.close());
  }
}

export class LiveSessionMonitor implements vscode.Disposable {
  private liveSessions = new Map<string, LiveSession>();
  private claudeBinary: string | undefined;
  private claudeSessions = new Map<string, LiveSession>();
  private refreshInFlight: Promise<Map<string, LiveSession>> | undefined;
  private readonly sessionsDirWatcher: fs.FSWatcher | undefined;
  private watchDebounceTimer: NodeJS.Timeout | undefined;
  private readonly pollTimer: NodeJS.Timeout;
  private readonly sessionsDir: string;
  private readonly codexSource: CliSessionSource;
  private readonly agySource: CliSessionSource;
  private readonly runClaudeAgents: () => Promise<string>;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    claudeHome: string,
    codexHome: string,
    agyHome: string,
    private readonly log: vscode.OutputChannel,
    runClaudeAgents?: () => Promise<string>,
    codexScanner: SessionScanner = new CodexSessionScanner(codexHome),
    agyScanner: SessionScanner = new AgySessionScanner(agyHome),
  ) {
    this.runClaudeAgents = runClaudeAgents ?? (() => this.runClaude(["agents", "--json"]));
    this.sessionsDir = path.join(claudeHome, "sessions");
    // The CLIs append to files in subfolders as they work, so each whole tree is a change signal; agy's presence folder
    // gets a lock file when a conversation opens.
    const codexDirs = [{ dir: codexSessionsDir(codexHome), isRecursive: true }];
    const agyDirs = [
      { dir: agyBrainDir(agyHome), isRecursive: true },
      { dir: agyPresenceDir(agyHome), isRecursive: false },
    ];
    this.codexSource = new CliSessionSource("Codex", codexScanner, codexDirs, log, () => void this.refreshCodex());
    this.agySource = new CliSessionSource("Antigravity", agyScanner, agyDirs, log, () => void this.refreshAgy());
    this.pollTimer = setInterval(() => void this.refresh(), POLL_INTERVAL_MS);
    this.sessionsDirWatcher = this.watchSessionsDir();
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
    await this.codexSource.update();
    return this.publish();
  }

  async refreshAgy(): Promise<Map<string, LiveSession>> {
    await this.agySource.update();
    return this.publish();
  }

  hasScannedCliSessions(): boolean {
    return this.codexSource.hasCompletedScan && this.agySource.hasCompletedScan;
  }

  // A missing or failing claude CLI keeps the last Claude sessions, so the other AIs' rows still update.
  private async runRefresh(): Promise<Map<string, LiveSession>> {
    const [claudeResult] = await Promise.allSettled([
      this.readClaudeSessions(),
      this.codexSource.update(),
      this.agySource.update(),
    ]);
    if (claudeResult.status === "fulfilled") {
      this.claudeSessions = claudeResult.value;
    } else {
      this.log.appendLine(`Live session refresh failed: ${String(claudeResult.reason)}`);
    }
    return this.publish();
  }

  private async readClaudeSessions(): Promise<Map<string, LiveSession>> {
    const claudeSessions = parseAgentsJson(await this.runClaudeAgents());
    await this.markBackgroundShells(claudeSessions);
    return claudeSessions;
  }

  // A rollout or transcript grows on every event, so fresh activity times are kept without firing a change for each one.
  private publish(): Map<string, LiveSession> {
    const refreshedSessions = new Map(this.claudeSessions);
    for (const cliSession of [...this.codexSource.sessions, ...this.agySource.sessions]) {
      refreshedSessions.set(cliSession.sessionId, cliSession);
    }
    const hasChanged = !sameLiveSessions(this.liveSessions, refreshedSessions);
    this.liveSessions = refreshedSessions;
    if (hasChanged) {
      this.changeEmitter.fire();
    }
    return this.liveSessions;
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

  private async runClaude(claudeArgs: string[]): Promise<string> {
    this.claudeBinary ??= await resolveClaudeBinary();
    return execFileText(this.claudeBinary, claudeArgs);
  }

  dispose(): void {
    clearInterval(this.pollTimer);
    clearTimeout(this.watchDebounceTimer);
    this.sessionsDirWatcher?.close();
    this.codexSource.dispose();
    this.agySource.dispose();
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
      rightSession.cwd !== leftSession.cwd ||
      rightSession.processCount !== leftSession.processCount) {
      return false;
    }
  }
  return true;
}
