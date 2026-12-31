import { HostSession } from "./hostSession";
import { readShownScreen } from "./phoneScreen";
import { HostedSession } from "./protocol";

export interface ScreenNeedsOptions {
  hostedSessions: () => HostedSession[];
  sessionOf: (sessionId: string) => HostSession;
  hasChatStarted: (hosted: HostedSession) => Promise<boolean>;
  // Its chat may have started, though nothing tells for sure which one it is.
  mayHaveChat: (hosted: HostedSession) => boolean;
  isAskingInTerminal: (hosted: HostedSession) => boolean;
  isAnswerPending: (session: HostSession) => boolean;
  isInFront: (session: HostSession) => boolean;
  startLimitMs: number;
  restMs: number;
  askLimitMs: number;
  // Once each time, and not while the user looks at the session's tab.
  onNeeded: (hosted: HostedSession) => void;
}

// Knows the sessions that wait for something only their screen shows, and that no ask tells a phone about.
export class ScreenNeeds {
  // Started from a phone with a first prompt. Without one, a session waits at its empty prompt box.
  private readonly startedAtMsByLaunchId = new Map<string, number>();
  private readonly restBySession = new WeakMap<HostSession, { screenId: string; sinceMs: number }>();
  private readonly askingSinceMs = new WeakMap<HostSession, number>();
  private readonly stuckSessions = new WeakSet<HostSession>();
  private readonly neededSessions = new WeakSet<HostSession>();
  private readonly untoldSessions = new WeakSet<HostSession>();

  constructor(private readonly options: ScreenNeedsOptions) {}

  expectChat(launchId: string): void {
    this.startedAtMsByLaunchId.set(launchId, Date.now());
  }

  isNeeded(session: HostSession): boolean {
    return this.neededSessions.has(session) && !this.options.isAnswerPending(session);
  }

  async check(): Promise<void> {
    const hostedSessions = this.options.hostedSessions();
    const hostedLaunchIds = new Set(hostedSessions.map(({ launchId }) => launchId));
    const endedLaunchIds = [...this.startedAtMsByLaunchId.keys()].filter((launchId) => !hostedLaunchIds.has(launchId));
    endedLaunchIds.forEach((launchId) => this.startedAtMsByLaunchId.delete(launchId));
    await Promise.all(hostedSessions.map((hosted) => this.checkSession(hosted, this.options.sessionOf(hosted.sessionId))));
  }

  private async checkSession(hosted: HostedSession, session: HostSession): Promise<void> {
    const isStuck = await this.isStuckBeforeChat(hosted, session);
    if (session.isStopping || this.options.isAnswerPending(session)) {
      this.restBySession.delete(session);
      this.askingSinceMs.delete(session);
      this.stuckSessions.delete(session);
      this.neededSessions.delete(session);
      return;
    }
    if (!this.hasAskedForLong(hosted, session) && !isStuck) {
      this.neededSessions.delete(session);
      return;
    }
    if (!this.neededSessions.has(session)) {
      this.neededSessions.add(session);
      this.untoldSessions.add(session);
    }
    if (this.untoldSessions.has(session) && !this.options.isInFront(session)) {
      this.untoldSessions.delete(session);
      this.options.onNeeded(hosted);
    }
  }

  // Once stuck, it stays so until its chat starts or may have started, because the user changes the screen by answering it.
  private async isStuckBeforeChat(hosted: HostedSession, session: HostSession): Promise<boolean> {
    const startedAtMs = this.startedAtMsByLaunchId.get(hosted.launchId);
    if (startedAtMs === undefined) {
      return false;
    }
    if (await this.options.hasChatStarted(hosted)) {
      this.startedAtMsByLaunchId.delete(hosted.launchId);
      return false;
    }
    if (this.options.mayHaveChat(hosted)) {
      this.stuckSessions.delete(session);
      return false;
    }
    const { screenId } = await readShownScreen(session);
    const rest = this.restBySession.get(session);
    const restingSinceMs = rest?.screenId === screenId ? rest.sinceMs : Date.now();
    this.restBySession.set(session, { screenId, sinceMs: restingSinceMs });
    const isResting = Date.now() - restingSinceMs >= this.options.restMs;
    if (isResting && Date.now() - startedAtMs >= this.options.startLimitMs) {
      this.stuckSessions.add(session);
    }
    return this.stuckSessions.has(session);
  }

  private hasAskedForLong(hosted: HostedSession, session: HostSession): boolean {
    if (!this.options.isAskingInTerminal(hosted)) {
      this.askingSinceMs.delete(session);
      return false;
    }
    const sinceMs = this.askingSinceMs.get(session) ?? Date.now();
    this.askingSinceMs.set(session, sinceMs);
    return Date.now() - sinceMs >= this.options.askLimitMs;
  }
}
