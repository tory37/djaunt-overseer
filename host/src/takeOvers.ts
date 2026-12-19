import * as fs from "fs";
import { resolveLoginShell } from "../../src/loginShell";
import { CarriedOptions, carriedOptionsOf, claudeArgumentsOf, doWordsSurviveShell, quotedWords, resumeWords } from "./carriedOptions";
import { ClaudeLiveFile, readClaudeLiveFiles } from "./claudeLiveFiles";
import { EndOutcome, OutsidePrograms, ProgramIdentity, ProgramRefusal } from "./outsidePrograms";
import { BackgroundWork, PhoneAi, PhoneError, PhoneSession, PhoneTakeOver, TakeOverActivity, TakeOverCheck } from "./phoneProtocol";
import { PhoneSessions, ResumePlan } from "./phoneSessions";
import { TakeOverNotice } from "./protocol";
import { SessionHost } from "./sessionHost";
import { TranscriptFactsReader } from "./transcriptFacts";

const QUIET_CHECKS_NEEDED = 2;
const START_CHECK_MS = 200;
const IDLE_STATUS = "idle";
const BUSY_STATUS = "busy";
const BACKGROUND_SHELL_STATUS = "shell";
const INTERACTIVE_KIND = "interactive";
const TERMINAL_ENTRYPOINT = "cli";

const UNPROVABLE_AIS: Record<Exclude<PhoneAi, "claude">, string> = {
  codex: "GPT sessions on the computer share one background program, so Overseer can't tell which program to end. Reply on the computer.",
  agy: "Antigravity doesn't record which program runs a session, so Overseer can't tell which one to end. Reply on the computer.",
};
const REFUSAL_MESSAGES: Record<ProgramRefusal, string> = {
  gone: "The session's program ended just now. Try again in a moment.",
  denied: "Windows doesn't let Overseer end that program. It may run as administrator.",
  otherProcess: "Another program now has that session's process id, so nothing was ended.",
  otherChat: "That terminal shows another session now, so nothing was ended.",
  notIdle: "Claude started working again.",
  stillRunning: "The session's program didn't end, so nothing else was started. End it on the computer.",
};
const SUSPENDED_HINT = "The session is suspended. Resume it here or on the computer.";

export type TakeOverTime = "now" | "idle";

export interface TakeOversOptions {
  host: SessionHost;
  sessions: PhoneSessions;
  programs: OutsidePrograms;
  claudeHome: string;
  checkSessions: () => Promise<void>;
  onChange: () => void;
  log: (message: string) => void;
  nowMs: () => number;
  checkMs: number;
  waitLimitMs: number;
  startLimitMs: number;
  doneShownMs: number;
}

// Everything that has to be true before the old program may end.
interface Proof {
  identity: ProgramIdentity;
  launchPids: number[];
  plan: ResumePlan;
  options: CarriedOptions;
}

interface TakeOver {
  session: PhoneSession;
  proof: Proof;
  facts: TranscriptFactsReader;
  // A phone's permit ends when the phone is cut off. Without one left, nobody wants this any more.
  permits: Set<AbortSignal>;
  time: TakeOverTime;
  endsAtMs: number;
  notice: TakeOverNotice;
}

function refusal(message: string): PhoneError {
  return new PhoneError("cantTakeOver", message);
}

function pause(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

function activityOf(status: string | undefined, work: BackgroundWork | null): TakeOverActivity {
  if (status !== IDLE_STATUS && status !== BACKGROUND_SHELL_STATUS) {
    return "busy";
  }
  if (status === BACKGROUND_SHELL_STATUS || (work !== null && Object.values(work).some((count) => count > 0))) {
    return "background";
  }
  return work === null ? "unknown" : "idle";
}

// Moves a session from a program outside the host into the host: ends that program, then resumes the same chat here.
export class TakeOvers {
  private readonly takeOvers = new Map<string, TakeOver>();
  private readonly begins = new Map<string, Promise<void>>();

  constructor(private readonly options: TakeOversOptions) {}

  async check(sessionId: string): Promise<TakeOverCheck> {
    const session = this.outsideSession(sessionId);
    try {
      const { identity, plan } = await this.prove(session);
      const liveFile = await this.liveFileOf(session.sessionId);
      const work = await this.backgroundWorkOf(new TranscriptFactsReader(plan.transcriptFile), liveFile);
      const activity = activityOf(liveFile.pid === identity.pid ? liveFile.status : BUSY_STATUS, work);
      return { canTakeOver: true, reason: null, activity, backgroundWork: work };
    } catch (error) {
      if (!(error instanceof PhoneError) || error.httpStatus >= 500) {
        throw error;
      }
      return { canTakeOver: false, reason: error.message, activity: "unknown", backgroundWork: null };
    }
  }

  // Answers once the program is proven and the take over runs or waits. What comes of it is in the session list.
  async begin(sessionId: string, time: TakeOverTime, permit: AbortSignal): Promise<void> {
    const id = this.options.sessions.find(sessionId).sessionId;
    while (this.begins.has(id)) {
      await this.begins.get(id);
    }
    permit.throwIfAborted();
    const begin = this.beginOnce(id, time, permit);
    const settled = begin.then(() => undefined, () => undefined);
    this.begins.set(id, settled);
    try {
      await begin;
    } finally {
      this.begins.delete(id);
    }
  }

  cancel(sessionId: string): void {
    const takeOver = this.takeOvers.get(this.options.sessions.find(sessionId).sessionId);
    if (takeOver?.notice.stage === "running") {
      throw new PhoneError("takeOverStarted", "The take over has already started");
    }
    if (takeOver !== undefined && takeOver.notice.stage !== "done") {
      this.drop(takeOver);
    }
  }

  cancelOnComputer(sessionId: string): void {
    const takeOver = this.takeOvers.get(sessionId);
    if (takeOver?.notice.stage === "waiting") {
      this.show(takeOver, { stage: "failed", message: "The wait was cancelled on the computer. Nothing was changed." });
    }
  }

  // Overseer Mobile is off. A program that is ending already ends, and its session stays suspended.
  cancelAll(): void {
    [...this.takeOvers.values()].filter(({ notice }) => notice.stage !== "running").forEach((takeOver) => this.drop(takeOver));
  }

  notices(): TakeOverNotice[] {
    return [...this.takeOvers.values()].map(({ notice }) => notice);
  }

  shownOnPhone(sessionId: string, isHosted: boolean): PhoneTakeOver | undefined {
    const { stage, endsAtMs, message } = this.takeOvers.get(sessionId)?.notice ?? {};
    if (isHosted || stage === undefined || stage === "done") {
      return undefined;
    }
    return { stage, ...(endsAtMs === undefined ? {} : { endsAtMs }), ...(message === undefined ? {} : { message }) };
  }

  private outsideSession(sessionId: string): PhoneSession {
    const session = this.options.sessions.find(sessionId);
    if (session.isHosted) {
      throw new PhoneError("alreadyRunning", "The phone can already use this session");
    }
    if (session.state === "suspended") {
      throw new PhoneError("notRunning", "The session is suspended. Resume it instead.");
    }
    return session;
  }

  private async beginOnce(sessionId: string, time: TakeOverTime, permit: AbortSignal): Promise<void> {
    const earlier = this.takeOvers.get(sessionId);
    if (earlier?.notice.stage === "waiting" || earlier?.notice.stage === "running") {
      earlier.permits.add(permit);
      earlier.time = time === "now" ? "now" : earlier.time;
      return;
    }
    const session = this.outsideSession(sessionId);
    const proof = await this.prove(session);
    permit.throwIfAborted();
    const takeOver: TakeOver = {
      session,
      proof,
      facts: new TranscriptFactsReader(proof.plan.transcriptFile),
      permits: new Set([permit]),
      time,
      endsAtMs: this.options.nowMs() + this.options.waitLimitMs,
      notice: { sessionId, title: session.title, stage: "running", launchPids: proof.launchPids },
    };
    this.takeOvers.set(sessionId, takeOver);
    this.show(takeOver, time === "now" ? { stage: "running" } : { stage: "waiting", endsAtMs: takeOver.endsAtMs });
    void this.run(takeOver);
  }

  private async prove(session: PhoneSession): Promise<Proof> {
    if (session.ai !== "claude") {
      throw refusal(UNPROVABLE_AIS[session.ai]);
    }
    const loginShell = resolveLoginShell(process.platform, process.env, fs.existsSync);
    if (process.platform !== "win32" || loginShell === undefined) {
      throw refusal("Taking over needs Windows with Git Bash on the computer.");
    }
    const liveFile = await this.liveFileOf(session.sessionId);
    if (liveFile.kind !== INTERACTIVE_KIND || liveFile.entrypoint !== TERMINAL_ENTRYPOINT) {
      throw refusal("This session doesn't run in a terminal, so Overseer can't take it over.");
    }
    if (liveFile.processStart === undefined) {
      throw refusal("This version of Claude Code doesn't record its process, so Overseer can't prove which program to end.");
    }
    const identity = { pid: liveFile.pid, processStart: liveFile.processStart, sessionId: session.sessionId, liveFile: liveFile.file };
    const plan = await this.options.sessions.planResume(session);
    const outcome = await this.options.programs.inspect(identity);
    if (outcome.kind === "refused") {
      throw refusal(REFUSAL_MESSAGES[outcome.reason]);
    }
    const { programPath, commandLine, launchPids } = outcome.facts;
    const claudeArguments = claudeArgumentsOf(programPath, commandLine);
    if (claudeArguments === undefined) {
      throw refusal("The program with that process id isn't Claude, so nothing was ended.");
    }
    const options = carriedOptionsOf(claudeArguments);
    if (options === undefined || !(await doWordsSurviveShell(loginShell, options.words))) {
      throw refusal("Claude was started with an option that Overseer can't pass on safely. Take it over on the computer.");
    }
    return { identity, launchPids, plan, options };
  }

  private async liveFileOf(sessionId: string): Promise<ClaudeLiveFile> {
    const liveFiles = (await readClaudeLiveFiles(this.options.claudeHome)).filter((liveFile) => liveFile.sessionId === sessionId);
    if (liveFiles.length === 0) {
      throw refusal("Overseer can't find the program that runs this session.");
    }
    if (liveFiles.length > 1) {
      throw refusal("This session is open in two programs on the computer. Close one of them first.");
    }
    return liveFiles[0];
  }

  // Null when the transcript can't tell.
  private async backgroundWorkOf(facts: TranscriptFactsReader, { status }: ClaudeLiveFile): Promise<BackgroundWork | null> {
    const work = (await facts.read().catch(() => undefined))?.backgroundWork;
    if (work === undefined) {
      return null;
    }
    const isShellMissed = status === BACKGROUND_SHELL_STATUS && work.shells + work.monitors === 0;
    return isShellMissed ? { ...work, shells: 1 } : work;
  }

  private async run(takeOver: TakeOver): Promise<void> {
    let release: (() => void) | undefined;
    try {
      release = await this.endOldProgram(takeOver);
      if (release !== undefined) {
        await this.resumeInHost(takeOver, release);
        this.show(takeOver, { stage: "done" });
        setTimeout(() => this.drop(takeOver), this.options.doneShownMs).unref();
      }
    } catch (error) {
      if (!(error instanceof PhoneError)) {
        this.options.log(`a take over failed: ${error instanceof Error ? error.name : "unknown"}`);
      }
      release?.();
      await this.options.checkSessions().catch(() => undefined);
      this.show(takeOver, { stage: "failed", message: error instanceof PhoneError ? error.message : `The take over broke off. ${SUSPENDED_HINT}` });
    }
  }

  // Undefined when the wait was cancelled, and nothing was changed. Otherwise nothing can start the session before the release.
  private async endOldProgram(takeOver: TakeOver): Promise<(() => void) | undefined> {
    const { proof } = takeOver;
    while (await this.waitUntilDue(takeOver)) {
      const mustBeIdle = takeOver.time === "idle";
      this.show(takeOver, { stage: "running" });
      const release = this.options.host.reserveSession(takeOver.session.sessionId);
      const outcome = await this.end(proof.identity, mustBeIdle).catch((error: unknown) => {
        release();
        throw error;
      });
      if (outcome.kind === "ended") {
        this.options.log(`a take over ended process ${proof.identity.pid}${outcome.isForced ? ", which didn't exit when asked" : ""}`);
        return release;
      }
      release();
      if (outcome.reason !== "notIdle") {
        throw refusal(REFUSAL_MESSAGES[outcome.reason]);
      }
      this.show(takeOver, { stage: "waiting", endsAtMs: takeOver.endsAtMs });
    }
    return undefined;
  }
  // A check that broke off says nothing about the program, so only a program that is really gone counts as ended.
  private async end(identity: ProgramIdentity, mustBeIdle: boolean): Promise<EndOutcome> {
    const { programs } = this.options;
    try {
      return await programs.end(identity, { mustBeIdle });
    } catch {
      const outcome = await programs.inspect(identity);
      const isGone = outcome.kind === "refused" && (outcome.reason === "gone" || outcome.reason === "otherProcess");
      return isGone ? { kind: "ended", isForced: true } : { kind: "refused", reason: "stillRunning" };
    }
  }

  private async waitUntilDue(takeOver: TakeOver): Promise<boolean> {
    let quietChecks = 0;
    while (takeOver.time === "idle" && quietChecks < QUIET_CHECKS_NEEDED) {
      await pause(this.options.checkMs);
      if (!this.isStillWanted(takeOver)) {
        return false;
      }
      if (this.options.nowMs() >= takeOver.endsAtMs) {
        throw refusal("The session didn't finish in time, so the wait ended. Nothing was changed.");
      }
      quietChecks = (await this.isQuiet(takeOver)) ? quietChecks + 1 : 0;
    }
    return this.isStillWanted(takeOver);
  }

  private async isQuiet({ session, proof, facts }: TakeOver): Promise<boolean> {
    const liveFile = await this.liveFileOf(session.sessionId);
    if (liveFile.pid !== proof.identity.pid || liveFile.processStart !== proof.identity.processStart) {
      throw refusal("The session was opened again on the computer, so the wait ended. Nothing was changed.");
    }
    return liveFile.status === IDLE_STATUS && activityOf(liveFile.status, await this.backgroundWorkOf(facts, liveFile)) === "idle";
  }

  private isStillWanted(takeOver: TakeOver): boolean {
    if (this.takeOvers.get(takeOver.session.sessionId) !== takeOver || takeOver.notice.stage === "failed") {
      return false;
    }
    if ([...takeOver.permits].every((permit) => permit.aborted)) {
      this.drop(takeOver);
      return false;
    }
    return true;
  }

  private async resumeInHost(takeOver: TakeOver, release: () => void): Promise<void> {
    const { session, proof, facts, permits } = takeOver;
    const { sessions, claudeHome } = this.options;
    const permit = [...permits].find(({ aborted }) => !aborted);
    if (permit === undefined) {
      throw refusal(`The phone was removed before it finished. ${SUSPENDED_HINT}`);
    }
    await this.options.checkSessions();
    const isOpenAgain = (await readClaudeLiveFiles(claudeHome)).some(({ sessionId }) => sessionId === session.sessionId);
    if (isOpenAgain) {
      throw refusal("The session was opened again on the computer, so the phone didn't resume it.");
    }
    const { permissionMode } = await facts.read();
    permit.throwIfAborted();
    release();
    try {
      await sessions.launchResumed(session, proof.plan, quotedWords(resumeWords(proof.options, permissionMode)), permit);
    } catch (error) {
      const isStartedOnComputer = error instanceof PhoneError && error.code === "alreadyRunning";
      if (!isStartedOnComputer) {
        throw refusal(`The session ended, but it couldn't be resumed. ${SUSPENDED_HINT}`);
      }
    }
    if (!(await this.hasStarted(session.sessionId))) {
      throw refusal(`Claude stopped right after it was resumed. ${SUSPENDED_HINT}`);
    }
  }

  // Claude can show a question before it writes its live file, so one that only runs on counts as started after a while.
  private async hasStarted(sessionId: string): Promise<boolean> {
    const deadlineMs = Date.now() + this.options.startLimitMs;
    while (Date.now() < deadlineMs) {
      if (!this.options.host.hostedSessions().some((hosted) => hosted.sessionId === sessionId)) {
        return false;
      }
      if ((await readClaudeLiveFiles(this.options.claudeHome)).some((liveFile) => liveFile.sessionId === sessionId)) {
        return true;
      }
      await pause(START_CHECK_MS);
    }
    return true;
  }

  private show(takeOver: TakeOver, shown: Pick<TakeOverNotice, "stage" | "endsAtMs" | "message">): void {
    const { sessionId, title, launchPids } = takeOver.notice;
    takeOver.notice = { sessionId, title, launchPids, ...shown };
    this.options.onChange();
  }

  private drop(takeOver: TakeOver): void {
    if (this.takeOvers.get(takeOver.session.sessionId) === takeOver) {
      this.takeOvers.delete(takeOver.session.sessionId);
      this.options.onChange();
    }
  }
}
