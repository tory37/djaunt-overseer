import { AgySessionScanner } from "../../src/agySessions";
import { pairAgyLaunches } from "../../src/agyLaunch";
import { isCliLaunchId } from "../../src/cliProgram";
import { pairCodexLaunches } from "../../src/codexLaunch";
import { CodexSessionScanner } from "../../src/codexSessions";
import { LiveSession, LiveStatus } from "../../src/liveParse";
import { liveTransitions } from "../../src/liveTransitions";
import { sessionIdsByTerminalPid } from "../../src/processAncestry";
import { ClaudeAncestry } from "../../src/processTable";
import { nextReadyIds, readyIdsAfterFocus } from "../../src/readyState";
import { readClaudeLiveFiles } from "./claudeLiveFiles";
import { PhoneAi } from "./phoneProtocol";
import { HostedSession } from "./protocol";
import { CliHomes } from "./transcriptFiles";

interface ClaudeProcessFile {
  pid: number;
  sessionId: string;
  status: LiveStatus;
}

// Reads what each CLI writes about itself, and starts none of them.
export class LiveSessionWatch {
  private readonly codexScanner: CodexSessionScanner;
  private readonly agyScanner: AgySessionScanner;
  private readonly claudeAncestry = new ClaudeAncestry();
  private readonly sessionIdByLaunchId = new Map<string, string>();
  private statuses = new Map<string, LiveStatus>();
  private currentIdByHostedId = new Map<string, string>();
  private readyIds: string[] = [];
  private running: Promise<void> | undefined;

  constructor(private readonly homes: CliHomes, private readonly hostedSessions: () => HostedSession[]) {
    this.codexScanner = new CodexSessionScanner(homes.codex);
    this.agyScanner = new AgySessionScanner(homes.agy);
  }

  // A caller that joins a check already under way could miss what it just changed, so it waits for a new one.
  async check(): Promise<void> {
    await this.running;
    this.running ??= this.checkOnce().finally(() => (this.running = undefined));
    await this.running;
  }

  statusOf(sessionId: string): LiveStatus | undefined {
    return this.statuses.get(sessionId);
  }

  isReady(sessionId: string): boolean {
    return this.readyIds.includes(sessionId);
  }

  markSeen(sessionId: string): void {
    this.readyIds = readyIdsAfterFocus(this.readyIds, sessionId);
  }

  // The session a hosted program shows now, which /clear or a first prompt changes without telling the host.
  currentIdOf(hosted: HostedSession): string {
    return this.currentIdByHostedId.get(hosted.sessionId) ?? hosted.sessionId;
  }

  private async checkOnce(): Promise<void> {
    const [claudeProcesses, codexSessions, agySessions] = await Promise.all([
      this.readClaudeProcesses(),
      this.codexScanner.scan(),
      this.agyScanner.scan(),
    ]);
    const statuses = new Map<string, LiveStatus>();
    for (const { sessionId, status } of [...claudeProcesses, ...codexSessions, ...agySessions]) {
      statuses.set(sessionId, statuses.get(sessionId) === "busy" ? "busy" : status);
    }
    const hostedSessions = this.hostedSessions();
    this.pairLaunches(hostedSessions, "codex", codexSessions);
    this.pairLaunches(hostedSessions, "agy", agySessions);
    const claudeIdsByPid = await this.claudeIdsByTerminalPid(claudeProcesses);
    this.currentIdByHostedId = new Map(
      hostedSessions.map(({ sessionId, pid }) => [sessionId, this.sessionIdByLaunchId.get(sessionId) ?? claudeIdsByPid.get(pid) ?? sessionId]),
    );
    const transitions = liveTransitions(this.statuses, statuses);
    this.readyIds = nextReadyIds({ readyIds: this.readyIds, transitions, currentStatuses: statuses, focusedSessionId: undefined });
    this.statuses = statuses;
  }

  private async readClaudeProcesses(): Promise<ClaudeProcessFile[]> {
    const liveFiles = await readClaudeLiveFiles(this.homes.claude);
    return liveFiles.map(({ pid, sessionId, status }) => ({ pid, sessionId, status: status === "busy" ? "busy" : "idle" }));
  }

  private async claudeIdsByTerminalPid(claudeProcesses: ClaudeProcessFile[]): Promise<Map<number, string>> {
    const isClaudeHosted = this.hostedSessions().some(({ sessionId }) => !isCliLaunchId(sessionId));
    if (!isClaudeHosted || claudeProcesses.length === 0) {
      return new Map();
    }
    const ancestorPids = await this.claudeAncestry.ancestorsOf(claudeProcesses.map(({ pid }) => pid));
    return sessionIdsByTerminalPid(claudeProcesses.map(({ pid, sessionId }) => ({ pid, sessionId, ancestorPids: ancestorPids.get(pid) ?? [] })));
  }

  private pairLaunches(hostedSessions: HostedSession[], ai: Exclude<PhoneAi, "claude">, liveSessions: LiveSession[]): void {
    const takenIds = new Set([...hostedSessions.map(({ sessionId }) => sessionId), ...this.sessionIdByLaunchId.values()]);
    const freeSessions = liveSessions.filter(({ sessionId }) => !takenIds.has(sessionId));
    const launches = hostedSessions
      .filter(({ sessionId, cli }) => cli === ai && isCliLaunchId(sessionId) && !this.sessionIdByLaunchId.has(sessionId))
      .map(({ sessionId, cwd, startedAtMs }) => ({ launchId: sessionId, cwd, launchedAtMs: startedAtMs }));
    const pairs =
      ai === "codex"
        ? pairCodexLaunches(launches, freeSessions).map(({ launch, codexSession }) => ({ launch, sessionId: codexSession.sessionId }))
        : pairAgyLaunches(launches, freeSessions).map(({ launch, session }) => ({ launch, sessionId: session.sessionId }));
    pairs.forEach(({ launch, sessionId }) => this.sessionIdByLaunchId.set(launch.launchId, sessionId));
  }
}
