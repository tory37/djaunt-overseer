import * as os from "os";
import * as path from "path";
import { AgyUsageAnswer, askAgyUsage } from "../../src/agyLimits";
import { defaultAgyHome } from "../../src/agySessions";
import { AGY_BINARY_NAME, CODEX_BINARY_NAME, cachedForMs, CLAUDE_BINARY_NAME } from "../../src/aiChoice";
import { resolveAgyCommand, resolveCliBinary } from "../../src/cliBinaries";
import { isCliLaunchId } from "../../src/cliProgram";
import { defaultCodexHome } from "../../src/codexSessions";
import { defaultClaudeHome } from "../../src/paths";
import { UsageReport } from "../../src/usageLimits";
import { isSameUsage, UsageReader } from "../../src/usageReader";
import { appFolderPath, groupEditsPath, phonesPath, PublishedSnapshot, readSnapshot, removedSessionsPath, snapshotPath, uploadsFolderPath, writePrivateJson } from "./hostFiles";
import { FirebaseSender, PushSender } from "./firebaseSender";
import { HostSession } from "./hostSession";
import { LiveSessionWatch } from "./liveSessionWatch";
import { ClaudeSignIn, SignInProgram } from "./claudeSignIn";
import { PairedPhones, PairingDesk } from "./pairedPhones";
import { OutsidePrograms, windowsPrograms } from "./outsidePrograms";
import { ASK_HOLD_LIMIT_MS } from "./permissionHook";
import { HeldAsk, PhoneAsks } from "./phoneAsks";
import { PhoneNotices } from "./phoneNotices";
import { AskOutcome, isPhoneAi, PhoneAi } from "./phoneProtocol";
import { PhoneServer } from "./phoneServer";
import { PhoneSessions } from "./phoneSessions";
import { PhoneUploads } from "./phoneUploads";
import { CompactionWatch, ContextReader, ModelReader } from "./sessionActivity";
import { ScreenNeeds } from "./screenNeeds";
import { SessionRemovals } from "./sessionRemovals";
import { SidebarGroups } from "./sidebarGroups";
import { AskContent, GroupEdit, HostedSession, HostStatus, PairingOffer, SidebarSnapshot, TakeOverNotice } from "./protocol";
import { askKindName, PhoneAccess, SessionHost } from "./sessionHost";
import { findTailscale, TailnetLink, TailscaleCommand } from "./tailnetLink";
import { TakeOvers } from "./takeOvers";
import { TrustQuestions } from "./trustQuestions";
import { CliHomes, TranscriptFiles } from "./transcriptFiles";

// Beside the app's signing key, outside the repo and the host's own folder.
const FIREBASE_KEY_PATH = path.join(os.homedir(), ".overseer-mobile", "firebase-service-account.json");
// Not one of the three ports Tailscale Funnel can open to the internet.
const PHONE_PORT = 47653;
const LINK_CHECK_MS = 15_000;
const SESSION_CHECK_MS = 1_500;
const CHECKS_SKIPPED_WITHOUT_PHONE = 10;
const CHECKS_SKIPPED_BEFORE_NOTICE = 3;
// Claude can rest for a moment between two parts of its work.
const FINISHED_REST_MS = 5_000;
const SCREEN_START_LIMIT_MS = 10_000;
const SCREEN_REST_MS = 5_000;
const SCREEN_ASK_LIMIT_MS = 4_000;
const USAGE_CHECK_MS = 60_000;
const PHONE_RETURN_MS = 10_000;
const ASK_REMINDER_MS = 10 * 60_000;
const INSTALLED_CLIS_CACHE_MS = 5 * 60_000;
const TAKE_OVER_CHECK_MS = 2_000;
const SIGN_IN_LIFETIME_MS = 10 * 60_000;
const TAKE_OVER_WAIT_LIMIT_MS = 4 * 60 * 60_000;
const TAKE_OVER_START_LIMIT_MS = 30_000;
// Long enough for every VS Code window to see it.
const TAKE_OVER_DONE_SHOWN_MS = 60_000;

export interface PhoneServiceOptions {
  directory: string;
  host: SessionHost;
  homes: CliHomes;
  port: number;
  findTailscale: () => TailscaleCommand | undefined;
  launchEnvironment: Record<string, string>;
  installedClis: () => Promise<PhoneAi[]>;
  agyCommand: () => Promise<string | undefined>;
  linkCheckMs: number;
  sessionCheckMs: number;
  askAgyUsage: () => Promise<AgyUsageAnswer>;
  usageCheckMs: number;
  askHoldLimitMs: number;
  askReminderMs: number;
  phoneReturnMs: number;
  outsidePrograms: OutsidePrograms;
  takeOverCheckMs: number;
  takeOverWaitLimitMs: number;
  takeOverStartLimitMs: number;
  claudeSignInProgram: () => Promise<SignInProgram>;
  pushSender?: PushSender;
  maxSentFileBytes?: number;
  finishedRestMs: number;
  screenStartLimitMs: number;
  screenRestMs: number;
  screenAskLimitMs: number;
  nowMs: () => number;
  log: (message: string) => void;
}

async function installedClis(): Promise<PhoneAi[]> {
  const isInstalled: Record<PhoneAi, () => Promise<boolean>> = {
    claude: () => resolveCliBinary(CLAUDE_BINARY_NAME).then(() => true, () => false),
    codex: () => resolveCliBinary(CODEX_BINARY_NAME).then(() => true, () => false),
    agy: async () => (await resolveAgyCommand()) !== undefined,
  };
  const ais = [CLAUDE_BINARY_NAME, CODEX_BINARY_NAME, AGY_BINARY_NAME] as PhoneAi[];
  const found = await Promise.all(ais.map((ai) => isInstalled[ai]()));
  return ais.filter((_, index) => found[index]);
}

export function phoneServiceOptions(): Omit<PhoneServiceOptions, "directory" | "host" | "log"> {
  return {
    homes: { claude: defaultClaudeHome(), codex: defaultCodexHome(), agy: defaultAgyHome() },
    port: PHONE_PORT,
    findTailscale,
    launchEnvironment: {},
    installedClis: cachedForMs(installedClis, INSTALLED_CLIS_CACHE_MS, Date.now),
    agyCommand: resolveAgyCommand,
    linkCheckMs: LINK_CHECK_MS,
    sessionCheckMs: SESSION_CHECK_MS,
    askAgyUsage,
    usageCheckMs: USAGE_CHECK_MS,
    askHoldLimitMs: ASK_HOLD_LIMIT_MS,
    askReminderMs: ASK_REMINDER_MS,
    phoneReturnMs: PHONE_RETURN_MS,
    outsidePrograms: windowsPrograms,
    takeOverCheckMs: TAKE_OVER_CHECK_MS,
    takeOverWaitLimitMs: TAKE_OVER_WAIT_LIMIT_MS,
    takeOverStartLimitMs: TAKE_OVER_START_LIMIT_MS,
    claudeSignInProgram: async () => ({ file: await resolveCliBinary(CLAUDE_BINARY_NAME), args: ["auth", "login"] }),
    finishedRestMs: FINISHED_REST_MS,
    screenStartLimitMs: SCREEN_START_LIMIT_MS,
    screenRestMs: SCREEN_REST_MS,
    screenAskLimitMs: SCREEN_ASK_LIMIT_MS,
    nowMs: Date.now,
  };
}

// Windows can give the pid of an ended program to a new one.
function programNameOf({ pid, startedAtMs }: HostedSession): string {
  return `${pid} ${startedAtMs}`;
}

export class PhoneService implements PhoneAccess {
  private readonly phones: PairedPhones;
  private readonly desk: PairingDesk;
  private readonly watch: LiveSessionWatch;
  private readonly contexts: ContextReader;
  private readonly models: ModelReader;
  private readonly compactions: CompactionWatch;
  private readonly asks: PhoneAsks;
  private readonly sessions: PhoneSessions;
  private readonly usageReader: UsageReader;
  private readonly moves: TakeOvers;
  private readonly removals: SessionRemovals;
  private readonly groups: SidebarGroups;
  private readonly uploads: PhoneUploads;
  private readonly notices: PhoneNotices;
  private readonly signIn: ClaudeSignIn;
  private readonly trustQuestions: TrustQuestions;
  private readonly screenNeeds: ScreenNeeds;
  private snapshot: PublishedSnapshot | undefined;
  private link: TailnetLink | undefined;
  private server: PhoneServer | undefined;
  private serverChange: Promise<void> = Promise.resolve();
  private sessionTimer: NodeJS.Timeout | undefined;
  private usageTimer: NodeJS.Timeout | undefined;
  private pushedUsage: UsageReport | undefined;
  private skippedChecks = 0;
  private lastPushed = "";

  constructor(private readonly options: PhoneServiceOptions) {
    const { directory, host, homes, nowMs } = options;
    this.phones = new PairedPhones(phonesPath(directory), nowMs);
    this.desk = new PairingDesk(nowMs);
    this.signIn = new ClaudeSignIn({ findProgram: options.claudeSignInProgram, lifetimeMs: SIGN_IN_LIFETIME_MS });
    this.uploads = new PhoneUploads(uploadsFolderPath(directory), nowMs);
    this.snapshot = readSnapshot(directory);
    this.usageReader = new UsageReader({ claudeHome: homes.claude, codexHome: homes.codex, askAgy: options.askAgyUsage, nowMs });
    this.watch = new LiveSessionWatch(homes, () => host.hostedSessions());
    this.notices = new PhoneNotices({
      phones: this.phones,
      sender: options.pushSender ?? new FirebaseSender({ keyPath: FIREBASE_KEY_PATH, log: options.log }),
      onPhoneGone: () => this.asks.phonesChanged(),
      log: options.log,
    });
    this.asks = new PhoneAsks({
      holdLimitMs: options.askHoldLimitMs,
      reminderMs: options.askReminderMs,
      phoneReturnMs: options.phoneReturnMs,
      isPhoneConnected: () => this.link !== undefined && this.phones.count > 0 && (this.server?.liveCount ?? 0) > 0,
      canNotifyPhone: () => this.link?.state.kind === "open" && this.notices.canReachPhone,
      notifyPhones: (sessionId) => this.notify("needsAnswer", sessionId),
      sessionIdOf: (session) => this.phoneIdOf(session),
      onChange: () => {
        this.server?.push({ type: "asks", asks: this.asks.list() });
        this.pushSessions();
      },
      onClosed: (closed, content) => {
        this.server?.push({ type: "askClosed", ...closed });
        this.options.log(`session ${closed.sessionId || "?"}: the ${askKindName(content)} closed: ${closed.outcome}`);
      },
    });
    this.trustQuestions = new TrustQuestions({
      hostedSessions: () => host.hostedSessions(),
      sessionOf: (sessionId) => host.sessionOf(sessionId),
      hasStarted: (hosted) => {
        const currentId = this.watch.currentIdOf(hosted);
        return hosted.cli === "codex" ? !isCliLaunchId(currentId) : this.watch.statusOf(currentId) !== undefined;
      },
      isInFront: (session) => host.isInFront(session),
      hold: (session, content) => this.holdAsk(session, content),
      inTurn: (session, work) => this.sessions.inTurn(session, work),
      log: options.log,
    });
    const transcripts = new TranscriptFiles(homes);
    this.screenNeeds = new ScreenNeeds({
      hostedSessions: () => host.hostedSessions(),
      sessionOf: (sessionId) => host.sessionOf(sessionId),
      hasChatStarted: async (hosted) => {
        const currentId = this.watch.currentIdOf(hosted);
        const ai = isPhoneAi(hosted.cli) ? hosted.cli : "claude";
        return this.watch.statusOf(currentId) === "busy" || (await transcripts.find(ai, currentId)) !== undefined;
      },
      mayHaveChat: (hosted) => this.watch.mayHaveChat(hosted),
      isAskingInTerminal: (hosted) => this.watch.isAsking(this.watch.currentIdOf(hosted)),
      isAnswerPending: (session) => this.asks.isWaiting(session),
      isInFront: (session) => host.isInFront(session),
      startLimitMs: options.screenStartLimitMs,
      restMs: options.screenRestMs,
      askLimitMs: options.screenAskLimitMs,
      onNeeded: (hosted) => this.noteScreenNeeded(this.watch.currentIdOf(hosted)),
    });
    this.contexts = new ContextReader(homes, transcripts);
    this.models = new ModelReader(homes.claude);
    this.compactions = new CompactionWatch(homes.claude);
    this.groups = new SidebarGroups({
      file: groupEditsPath(directory),
      snapshot: () => this.snapshot,
      programOf: (sessionId) => {
        const hosted = host.hostedSessions().find((candidate) => this.watch.currentIdOf(candidate) === sessionId);
        return hosted && programNameOf(hosted);
      },
      currentIdOf: (program) => {
        const hosted = host.hostedSessions().find((candidate) => programNameOf(candidate) === program);
        return hosted && this.watch.currentIdOf(hosted);
      },
      log: options.log,
    });
    this.sessions = new PhoneSessions({
      host,
      asks: this.asks,
      watch: this.watch,
      screenNeeds: this.screenNeeds,
      contexts: this.contexts,
      models: this.models,
      compactions: this.compactions,
      transcripts,
      snapshot: () => this.snapshot,
      launchEnvironment: options.launchEnvironment,
      installedClis: options.installedClis,
      agyCommand: options.agyCommand,
      takeOverOf: (sessionId, isHosted) => this.moves.shownOnPhone(sessionId, isHosted),
      isRemoved: (sessionId) => this.removals.isRemoved(sessionId),
      groups: this.groups,
      hostFolder: directory,
    });
    this.moves = new TakeOvers({
      host,
      sessions: this.sessions,
      programs: options.outsidePrograms,
      claudeHome: homes.claude,
      checkSessions: () => this.watch.check(),
      onChange: () => this.pushSessions(),
      log: options.log,
      nowMs,
      checkMs: options.takeOverCheckMs,
      waitLimitMs: options.takeOverWaitLimitMs,
      startLimitMs: options.takeOverStartLimitMs,
      doneShownMs: TAKE_OVER_DONE_SHOWN_MS,
    });
    this.removals = new SessionRemovals({
      file: removedSessionsPath(directory),
      host,
      sessions: this.sessions,
      takeOvers: this.moves,
      programs: options.outsidePrograms,
      claudeHome: homes.claude,
      checkSessions: () => this.watch.check(),
      log: options.log,
    });
  }

  open(): void {
    if (this.link !== undefined) {
      return;
    }
    const { port, linkCheckMs, findTailscale: find, log } = this.options;
    this.link = new TailnetLink({ port, checkMs: linkCheckMs, findTailscale: find, log });
    this.uploads.removeOld();
    this.refresh();
    this.sessionTimer = setInterval(() => void this.checkSessions().catch((error: unknown) => this.logFailure(error)), this.options.sessionCheckMs);
    this.usageTimer = setInterval(() => this.checkUsage(), this.options.usageCheckMs);
  }

  async close(): Promise<void> {
    clearInterval(this.sessionTimer);
    clearInterval(this.usageTimer);
    this.desk.withdraw();
    this.asks.releaseAll();
    this.server?.cutOff();
    this.moves.cancelAll();
    this.signIn.cancel();
    this.link?.stop();
    this.link = undefined;
    this.savePhonesIfDue();
    await this.applyServer();
  }

  private savePhonesIfDue(): void {
    try {
      this.phones.saveIfDue();
    } catch (error) {
      this.logFailure(error);
    }
  }

  describe(): Pick<HostStatus, "phoneLink" | "phones"> {
    const phones = this.phones.list().map((phone) => ({ ...phone, isConnected: this.server?.isConnected(phone.phoneId) ?? false }));
    return { phoneLink: this.link?.state, phones };
  }

  publish(snapshot: SidebarSnapshot, publisherPid: number): void {
    this.saveSnapshot({ ...snapshot, publisherPid });
    this.pushSessions();
  }

  private saveSnapshot(snapshot: PublishedSnapshot): void {
    this.snapshot = snapshot;
    writePrivateJson(snapshotPath(this.options.directory), snapshot);
  }

  async offerPairing(): Promise<PairingOffer> {
    const { secret, expiresAtMs } = this.desk.open();
    await this.applyServer();
    await this.link?.check();
    const state = this.link?.state;
    const identity = this.link?.identity;
    if (state?.kind !== "open" || identity === undefined) {
      this.withdrawPairing();
      throw new Error(state?.kind === "waiting" ? state.reason : "Tailscale did not open the connection yet.");
    }
    return { hostName: identity.hostName, address: identity.addresses[0], port: state.port, secret, expiresAtMs };
  }

  withdrawPairing(): void {
    this.desk.withdraw();
    this.refresh();
  }

  revokePhone(phoneId: string): void {
    this.server?.disconnect(phoneId);
    this.signIn.cancelOf(phoneId);
    try {
      this.phones.remove(phoneId);
    } catch (error) {
      throw new Error("The phone is cut off, but that could not be saved yet. Overseer keeps trying.", { cause: error });
    } finally {
      if (this.phones.count === 0) {
        this.asks.releaseAll();
      } else {
        this.asks.phonesChanged();
      }
      this.refresh();
    }
  }

  holdAsk(session: HostSession, content: AskContent): HeldAsk | undefined {
    const held = this.asks.hold(session, content);
    if (held === undefined) {
      this.noteAskLeft(session, content, this.asks.whyNotHeld(session));
    } else {
      this.options.log(`session ${this.phoneIdOf(session) || "?"}: a ${askKindName(content)} was held for the phones`);
    }
    return held;
  }

  noteAskLeft(session: HostSession, content: AskContent, reason: string): void {
    this.options.log(`session ${this.phoneIdOf(session) || "?"}: a ${askKindName(content)} was left to the terminal: ${reason}`);
  }

  private phoneIdOf(session: HostSession): string {
    const hosted = session.describe();
    return hosted === undefined ? "" : this.watch.currentIdOf(hosted);
  }

  releaseAsks(session: HostSession, outcome: AskOutcome): void {
    this.asks.release(session, outcome);
  }

  takeOvers(): TakeOverNotice[] {
    const windowPid = this.snapshot?.publisherPid;
    return this.moves.notices().map((notice) => ({ ...notice, ...(windowPid === undefined ? {} : { windowPid }) }));
  }

  cancelTakeOver(sessionId: string): void {
    this.moves.cancelOnComputer(sessionId);
  }

  removedSessionIds(): string[] {
    this.forgetReopened();
    return this.removals.pendingIds();
  }

  // After /clear the host still holds a session under its old id, which says nothing about the old chat.
  private forgetReopened(): void {
    const hosted = this.options.host.hostedSessions();
    const hostedIds = hosted.flatMap((session) => [this.watch.currentIdOf(session), ...(isCliLaunchId(session.launchId) ? [session.launchId] : [])]);
    this.removals.forgetReopened((sessionId) => hostedIds.includes(sessionId) || this.watch.statusOf(sessionId) !== undefined);
  }

  // The sidebar's next snapshot comes a moment later, and until then the old one would show the sessions again.
  forgetRemoved(sessionIds: string[]): void {
    if (this.snapshot !== undefined) {
      const isKept = (sessionId: string): boolean => !sessionIds.includes(sessionId);
      this.saveSnapshot({
        ...this.snapshot,
        groups: this.snapshot.groups.map((group) => ({ ...group, sessionIds: group.sessionIds.filter(isKept) })),
        sessions: this.snapshot.sessions.filter(({ sessionId }) => isKept(sessionId)),
      });
    }
    this.removals.forget(sessionIds);
    this.pushSessions();
  }

  groupEdits(): GroupEdit[] {
    return this.groups.pendingEdits();
  }

  forgetGroupEdits(editIds: string[]): void {
    this.groups.forget(editIds, (groups) => {
      if (this.snapshot !== undefined) {
        this.saveSnapshot({ ...this.snapshot, groups });
      }
    });
    this.pushSessions();
  }

  private refresh(): void {
    void this.applyServer()
      .then(() => this.link?.check())
      .catch((error: unknown) => this.logFailure(error));
  }

  // The port is open only while a paired phone could use it, or one could pair.
  private applyServer(): Promise<void> {
    this.serverChange = this.serverChange
      .catch(() => undefined)
      .then(async () => {
        const isWanted = this.link !== undefined && (this.phones.count > 0 || this.desk.isOffering);
        if (isWanted && this.server === undefined) {
          const server = this.newServer();
          const target = await server.listen();
          this.server = server;
          this.link?.setTarget(target);
        } else if (!isWanted && this.server !== undefined) {
          const { server } = this;
          this.server = undefined;
          this.link?.setTarget(undefined);
          await server.close();
        }
      });
    return this.serverChange;
  }

  private newServer(): PhoneServer {
    return new PhoneServer({
      port: this.options.port,
      computerName: os.hostname(),
      appFolder: appFolderPath(this.options.directory),
      phones: this.phones,
      desk: this.desk,
      sessions: this.sessions,
      asks: this.asks,
      takeOvers: this.moves,
      removals: this.removals,
      groups: this.groups,
      onGroupsChanged: () => this.pushSessions(),
      uploads: this.uploads,
      maxSentFileBytes: this.options.maxSentFileBytes,
      notices: this.notices,
      signIn: this.signIn,
      identity: () => this.link?.identity,
      refreshSessions: async () => {
        await this.checkActivity();
        this.pushSessions();
      },
      refreshUsage: () => this.refreshUsage({ isAskedFor: true }),
      knownUsage: () => this.usageReader.report(),
      onLive: () => this.checkUsage(),
      markSeen: (sessionId) => this.watch.markSeen(sessionId),
      onPaired: () => this.refresh(),
      log: this.options.log,
      logFailure: (error) => this.logFailure(error),
    });
  }

  private async checkSessions(): Promise<void> {
    this.savePhonesIfDue();
    if (this.server === undefined) {
      return;
    }
    if (this.phones.count === 0 && !this.desk.isOffering) {
      await this.applyServer();
      return;
    }
    const skippedWithoutPhone = this.notices.canReachPhone ? CHECKS_SKIPPED_BEFORE_NOTICE : CHECKS_SKIPPED_WITHOUT_PHONE;
    if (this.server.liveCount === 0 && this.skippedChecks < skippedWithoutPhone) {
      this.skippedChecks += 1;
      return;
    }
    this.skippedChecks = 0;
    await this.checkActivity();
    await this.trustQuestions.check().catch((error: Error) => this.options.log(`the trust check failed: ${error.name}`));
    await this.screenNeeds.check().catch((error: Error) => this.options.log(`the screen check failed: ${error.name}`));
    this.pushSessions();
    this.notifyFinished();
  }

  private async checkActivity(): Promise<void> {
    const markedIds = this.compactions.markedIds(Date.now());
    await this.watch.check();
    this.forgetReopened();
    this.groups.followSessions();
    this.compactions.update(markedIds, (sessionId) => this.watch.statusOf(sessionId), Date.now());
    const hosted: { sessionId: string; ai: PhoneAi }[] = this.options.host
      .hostedSessions()
      .map((session) => ({ sessionId: this.watch.currentIdOf(session), ai: isPhoneAi(session.cli) ? session.cli : "claude" }));
    await Promise.all([this.contexts.check(hosted), this.models.check(hosted)]);
  }

  // Someone who looks at a session, on a phone or at the computer, doesn't need to hear about it.
  private notifyFinished(): void {
    const finishedIds = this.watch.takeFinished(this.options.finishedRestMs);
    if (finishedIds.length === 0 || (this.server?.liveCount ?? 0) > 0 || this.options.host.isSomeoneAtDesk) {
      return;
    }
    const finished = this.sessions.list().filter(({ sessionId, isHosted, needsAnswer }) => finishedIds.includes(sessionId) && isHosted && !needsAnswer);
    finished.forEach(({ sessionId }) => void this.notify("finished", sessionId));
  }

  private noteScreenNeeded(sessionId: string): void {
    this.options.log(`session ${sessionId}: it waits for something that only its screen shows`);
    if ((this.server?.liveCount ?? 0) === 0) {
      void this.notify("needsAnswer", sessionId);
    }
  }

  private async notify(kind: "needsAnswer" | "finished", sessionId: string): Promise<boolean> {
    try {
      return await this.notices.notify(kind, sessionId);
    } catch (error) {
      this.logFailure(error);
      return false;
    }
  }

  private checkUsage(): void {
    if ((this.server?.liveCount ?? 0) > 0) {
      void this.refreshUsage().catch((error: unknown) => this.logFailure(error));
    }
  }

  private async refreshUsage(request?: { isAskedFor: boolean }): Promise<UsageReport> {
    const usage = await this.usageReader.check(request);
    if (!isSameUsage(usage, this.pushedUsage)) {
      this.pushedUsage = usage;
      this.server?.push({ type: "usage", usage });
    }
    return usage;
  }

  private pushSessions(): void {
    if (this.server === undefined) {
      return;
    }
    const list = this.sessions.listWithGroups();
    const pushed = JSON.stringify(list);
    if (pushed !== this.lastPushed) {
      this.lastPushed = pushed;
      this.server.push({ type: "sessions", ...list });
    }
  }

  // An error's message can repeat a phone's text, so only where it happened is logged.
  private logFailure(error: unknown): void {
    const stack = error instanceof Error ? (error.stack ?? "") : "";
    const places = stack.split("\n").filter((line) => /^\s+at /.test(line));
    this.options.log(`a phone request failed: ${error instanceof Error ? error.name : "unknown"}\n${places.join("\n")}`);
  }
}
