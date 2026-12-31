import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { resumeAgyCommand } from "../../src/agyLaunch";
import { modelArgument, newSessionCommand, quoteForShell } from "../../src/claudeLaunch";
import { CLAUDE_MODELS, ClaudeModel } from "../../src/claudeModels";
import {
  AGY_LAUNCH_ID_PREFIX,
  cliEnvOf,
  CODEX_LAUNCH_ID_PREFIX,
  hostedProgram,
  isCliLaunchId,
  loginShellArgs,
  SESSION_ID_ENV_VAR,
} from "../../src/cliProgram";
import { NEW_CODEX_SESSION_COMMAND, resumeCodexCommand } from "../../src/codexLaunch";
import { resolveLoginShell } from "../../src/loginShell";
import { isProcessAlive } from "../../src/processTable";
import { promptParameters } from "../../src/sessionCommands";
import { Transcript } from "./chatReader";
import { HostRefusal } from "./hostConnection";
import { PublishedSnapshot } from "./hostFiles";
import { HostSession } from "./hostSession";
import { LiveSessionWatch } from "./liveSessionWatch";
import { switchModel } from "./modelMenu";
import { PhoneAsks } from "./phoneAsks";
import { isPhoneAi, PhoneAi, PhoneError, PhoneSession, PhoneTakeOver, SessionList, ShownScreen, StartOptions } from "./phoneProtocol";
import { readShownScreen, screenAfter, screenInputFrom } from "./phoneScreen";
import { safeFileName } from "./phoneUploads";
import { CompactionWatch, ContextReader, ModelReader } from "./sessionActivity";
import { findProjectFolders, isLocalFolder, isLocalPath, ProjectFolders } from "./projectFolders";
import { pause, typePrompt, Typing, withoutKeyPresses } from "./promptTyping";
import { HostedSession, isSessionId, SnapshotGroup, SnapshotSession } from "./protocol";
import { ScreenNeeds } from "./screenNeeds";
import { SessionFiles } from "./sessionFiles";
import { SessionHost } from "./sessionHost";
import { SidebarGroups } from "./sidebarGroups";
import { TranscriptFiles } from "./transcriptFiles";

const ESCAPE = "\x1b";
const EXIT_COMMAND = "/exit";
const EXIT_PROBE_WAIT_MS = 2_000;
const EXIT_WAIT_MS = 8_000;
const MAX_NAME_CHARS = 100;
// Windows takes about 32,000 characters in one command line.
const MAX_FIRST_PROMPT_CHARS = 8_000;
const MAX_PROMPT_CHARS = 100_000;
const CONTROL_CHARACTER = /[\x00-\x1f\x7f-\x9f]/;
const MENU_CLOSE_MS = 2_000;
const MENU_CHECK_MS = 100;
const FOLDER_RETRY_MS = 5_000;
const NEW_SESSION_TITLES: Record<PhoneAi, string> = { claude: "New session", codex: "GPT", agy: "Antigravity" };

export interface PhoneSessionsOptions {
  host: SessionHost;
  asks: PhoneAsks;
  watch: LiveSessionWatch;
  screenNeeds: ScreenNeeds;
  contexts: ContextReader;
  models: ModelReader;
  compactions: CompactionWatch;
  transcripts: TranscriptFiles;
  snapshot: () => PublishedSnapshot | undefined;
  launchEnvironment: Record<string, string>;
  installedClis: () => Promise<PhoneAi[]>;
  agyCommand: () => Promise<string | undefined>;
  takeOverOf: (sessionId: string, isHosted: boolean) => PhoneTakeOver | undefined;
  isRemoved: (sessionId: string) => boolean;
  groups: SidebarGroups;
  // The host's data folder, which a phone may never read.
  hostFolder: string;
}

export interface ResumePlan {
  transcriptFile: string;
  folder: string;
  cliCommand: string;
}

// Git Bash rewrites an argument that looks like a path before it starts a Windows program. A space in front stops that,
// but a slash command must come first in its prompt, and there a doubled slash gives the single one back.
function firstPromptArgument(prompt: string): string {
  const isRewritable = process.platform === "win32" && prompt.includes("/");
  if (isRewritable && prompt.lastIndexOf("/") === 0) {
    return quoteForShell(`/${prompt}`);
  }
  return quoteForShell(isRewritable || prompt.startsWith("-") ? ` ${prompt}` : prompt);
}

function nameFrom(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const isNameAllowed = typeof value === "string" && value.length <= MAX_NAME_CHARS && !CONTROL_CHARACTER.test(value) && !value.startsWith("-");
  if (!isNameAllowed) {
    throw new PhoneError("badRequest", `A name is one line of up to ${MAX_NAME_CHARS} characters and doesn't start with a dash`);
  }
  return value;
}

// A network folder is never read: opening it would send this account's sign-in to its server.
function localFolderOf(folder: string | undefined): string | undefined {
  return folder !== undefined && isLocalPath(folder) ? folder : undefined;
}

function requireClaudeModel(value: unknown): ClaudeModel {
  const model = CLAUDE_MODELS.find(({ alias }) => alias === value);
  if (model === undefined) {
    throw new PhoneError("badRequest", "Pick one of the offered models");
  }
  return model;
}

export function promptFrom(value: unknown, maxChars = MAX_PROMPT_CHARS): string {
  const prompt = typeof value === "string" ? withoutKeyPresses(value).trim() : "";
  if (prompt === "" || prompt.length > maxChars) {
    throw new PhoneError("badRequest", `A prompt is text of up to ${maxChars} characters`);
  }
  return prompt;
}

// A permit is the asking phone's. It is aborted when that phone is cut off, and nothing it asked for happens after that.
export class PhoneSessions {
  private readonly typingBySession = new Map<HostSession, Promise<unknown>>();
  private readonly filesBySession = new Map<string, Promise<SessionFiles>>();
  private readonly folderRetryAtMsBySession = new Map<string, number>();

  constructor(private readonly options: PhoneSessionsOptions) {}

  list(): PhoneSession[] {
    const snapshot = this.options.snapshot();
    const hostedById = new Map(this.options.host.hostedSessions().map((hosted) => [this.options.watch.currentIdOf(hosted), hosted]));
    const savedById = new Map(snapshot?.sessions.map((saved) => [saved.sessionId, saved]));
    const listed = new Map<string, PhoneSession>();
    for (const group of this.options.groups.list()) {
      for (const sessionId of group.sessionIds) {
        const saved = savedById.get(sessionId);
        const isHidden = this.options.isRemoved(sessionId) && !hostedById.has(sessionId);
        const isKnown = saved !== undefined || hostedById.has(sessionId);
        if (isKnown && isSessionId(sessionId) && !isHidden && !listed.has(sessionId)) {
          listed.set(sessionId, this.describe(sessionId, saved, group, hostedById.get(sessionId)));
        }
      }
    }
    for (const [sessionId, hosted] of hostedById) {
      if (!listed.has(sessionId)) {
        listed.set(sessionId, this.describe(sessionId, undefined, undefined, hosted));
      }
    }
    return [...listed.values()];
  }

  listWithGroups(): SessionList {
    const groups = this.options.groups.describe();
    return { sessions: this.list(), ...(groups === undefined ? {} : { groups }) };
  }

  moveToGroup(sessionId: string, value: unknown): void {
    const { groups } = this.options;
    groups.move(this.find(sessionId).sessionId, groups.requestedGroup(value));
  }

  find(sessionId: string): PhoneSession {
    const session = this.list().find((listed) => listed.sessionId === sessionId || listed.launchId === sessionId);
    if (session === undefined) {
      throw new PhoneError("notFound", "There is no such session");
    }
    return session;
  }

  transcriptOf(sessionId: string): Promise<Transcript | undefined> {
    const session = this.find(sessionId);
    return this.options.transcripts.find(session.ai, session.sessionId);
  }

  // Kept while the host runs, so a file the chat named stays readable after its page was read. Two first reads share one.
  async filesOf(sessionId: string): Promise<SessionFiles> {
    const session = this.find(sessionId);
    this.forgetRemovedFiles();
    const known = this.filesBySession.get(session.sessionId) ?? this.newFiles(session);
    this.filesBySession.set(session.sessionId, known);
    const files = await known;
    if (session.folder !== null) {
      files.folder = localFolderOf(session.folder);
    } else if (files.folder === undefined && Date.now() >= (this.folderRetryAtMsBySession.get(session.sessionId) ?? 0)) {
      // A new chat writes its folder only with its first lines.
      this.folderRetryAtMsBySession.set(session.sessionId, Date.now() + FOLDER_RETRY_MS);
      files.folder = localFolderOf(await this.transcriptFolderOf(session).catch(() => undefined));
    }
    return files;
  }

  private forgetRemovedFiles(): void {
    for (const sessionId of this.filesBySession.keys()) {
      if (this.options.isRemoved(sessionId)) {
        this.filesBySession.delete(sessionId);
        this.folderRetryAtMsBySession.delete(sessionId);
      }
    }
  }

  private async newFiles(session: PhoneSession): Promise<SessionFiles> {
    const folder = session.folder ?? (await this.transcriptFolderOf(session).catch(() => undefined));
    return new SessionFiles(localFolderOf(folder), this.options.hostFolder);
  }

  private async transcriptFolderOf({ ai, sessionId }: PhoneSession): Promise<string | undefined> {
    const transcript = await this.options.transcripts.find(ai, sessionId);
    return transcript === undefined ? undefined : this.options.transcripts.folderOf(transcript);
  }

  hostSessionOf(sessionId: string): HostSession {
    return this.options.host.sessionOf(this.hostedIdOf(this.find(sessionId)));
  }

  async startOptions(): Promise<StartOptions> {
    const commands = this.options.snapshot()?.sessionCommands ?? [];
    return {
      folders: this.recentFolders(),
      ...(await this.projectFolders()),
      ais: await this.options.installedClis(),
      claudeModels: [...CLAUDE_MODELS],
      commands: commands.map(({ name, prompt }) => ({ name, prompt, parameters: promptParameters(prompt) })),
    };
  }

  async prompt(sessionId: string, value: unknown, permit: AbortSignal): Promise<void> {
    const prompt = promptFrom(value);
    const hostSession = this.hostSessionOf(sessionId);
    const isSent = await this.typeInTurn(hostSession, prompt, permit);
    permit.throwIfAborted();
    if (!isSent) {
      throw this.notAtPrompt(hostSession);
    }
  }

  private notAtPrompt(hostSession: HostSession): PhoneError {
    if (this.options.asks.isWaiting(hostSession)) {
      const aiName = hostSession.describe()?.cli === "codex" ? "Codex" : "Claude";
      return new PhoneError("notAtPrompt", `${aiName} is waiting for an answer. Answer it first.`);
    }
    if (this.isAskingInTerminal(hostSession)) {
      return new PhoneError("notAtPrompt", "Claude is asking something in its terminal. Answer it there first.");
    }
    return new PhoneError("notAtPrompt", "The session isn't waiting for a prompt. Look at its screen to see what it asks.");
  }

  screen(sessionId: string): Promise<ShownScreen> {
    return readShownScreen(this.hostSessionOf(sessionId));
  }

  // The input answers the screen the phone saw, so it is typed only while that screen still shows.
  async typeOnScreen(sessionId: string, body: Record<string, unknown>, permit: AbortSignal): Promise<ShownScreen> {
    const { screenId, typed } = screenInputFrom(body);
    const hostSession = this.hostSessionOf(sessionId);
    return this.inTurn(hostSession, async () => {
      const shown = await readShownScreen(hostSession);
      permit.throwIfAborted();
      if (this.options.asks.isWaiting(hostSession)) {
        throw this.notAtPrompt(hostSession);
      }
      if (hostSession.isStopping) {
        throw new PhoneError("notRunning", "The session is ending");
      }
      if (shown.screenId !== screenId) {
        throw new PhoneError("screenChanged", "The screen has changed. Look at it again.");
      }
      hostSession.type(typed);
      return screenAfter(hostSession, screenId);
    });
  }

  async switchModel(sessionId: string, value: unknown, permit: AbortSignal): Promise<void> {
    const { name } = requireClaudeModel(value);
    if (this.find(sessionId).ai !== "claude") {
      throw new PhoneError("badRequest", "Only a Claude session can switch its model from here");
    }
    const { watch } = this.options;
    const hostSession = this.hostSessionOf(sessionId);
    const result = await this.typeWhenNotAsked(hostSession, permit, async (typing) => {
      if (watch.statusOf(this.currentIdOf(hostSession)) === "busy") {
        throw new PhoneError("modelNotSwitched", "Claude is working. Switch the model when it's done.");
      }
      const outcome = await switchModel(typing, name);
      if (outcome !== "notAtPrompt") {
        await this.forgetMenu(hostSession);
      }
      return outcome;
    });
    permit.throwIfAborted();
    if (result === "failed") {
      throw new PhoneError("modelNotSwitched", `The computer couldn't switch to ${name}. Open the terminal and use /model there.`);
    }
    if (result !== "switched") {
      throw this.notAtPrompt(hostSession);
    }
  }

  // Claude says it waits while its menu is open, so closing the menu would look like a finished turn.
  private async forgetMenu(hostSession: HostSession): Promise<void> {
    const { watch } = this.options;
    const deadlineMs = Date.now() + MENU_CLOSE_MS;
    await watch.check();
    while (this.isAskingInTerminal(hostSession) && Date.now() < deadlineMs) {
      await pause(MENU_CHECK_MS);
      await watch.check();
    }
    watch.markSeen(this.currentIdOf(hostSession));
  }

  stopTurn(sessionId: string): void {
    this.hostSessionOf(sessionId).type(ESCAPE);
  }

  async suspend(sessionId: string, permit: AbortSignal): Promise<void> {
    const hostedId = this.hostedIdOf(this.find(sessionId));
    const hostSession = this.options.host.sessionOf(hostedId);
    hostSession.endAskedBy = "a phone";
    let isAskedToExit = false;
    try {
      // /exit typed into a question would answer it, so typeInTurn types nothing then and the session is ended without it.
      isAskedToExit = await this.typeInTurn(hostSession, EXIT_COMMAND, permit, EXIT_PROBE_WAIT_MS);
    } finally {
      // A phone that is cut off can leave the session running.
      if (!isAskedToExit || permit.aborted) {
        hostSession.endAskedBy = undefined;
      }
    }
    permit.throwIfAborted();
    if (isAskedToExit) {
      await Promise.race([hostSession.ended, new Promise((resolve) => setTimeout(resolve, EXIT_WAIT_MS).unref())]);
    }
    await this.endNow(hostSession);
  }

  async end(sessionId: string): Promise<void> {
    await this.endNow(this.hostSessionOf(sessionId));
  }

  private async endNow(hostSession: HostSession): Promise<void> {
    if (!hostSession.isStopping) {
      hostSession.end("a phone");
    }
    await hostSession.ended;
  }

  async resume(sessionId: string, permit: AbortSignal): Promise<void> {
    await this.options.watch.check();
    const session = this.find(sessionId);
    if (session.state !== "suspended") {
      throw new PhoneError("alreadyRunning", "The session is already running");
    }
    const plan = await this.planResume(session);
    permit.throwIfAborted();
    await this.launchResumed(session, plan, "", permit);
  }

  async planResume(session: PhoneSession): Promise<ResumePlan> {
    const transcript = await this.options.transcripts.find(session.ai, session.sessionId);
    if (transcript === undefined) {
      throw new PhoneError("notFound", "The session has no saved chat to resume");
    }
    const folder = (await this.options.transcripts.folderOf(transcript)) ?? session.folder;
    if (folder === null || !isLocalFolder(folder)) {
      throw new PhoneError("folderMissing", "The session's folder is gone");
    }
    return { transcriptFile: transcript.file, folder, cliCommand: await this.resumeCommand(session) };
  }

  async launchResumed({ sessionId, ai, title }: PhoneSession, plan: ResumePlan, extraOptions: string, permit: AbortSignal): Promise<void> {
    this.freeHostedId(sessionId);
    await this.launch({ sessionId, ai, name: title, folder: plan.folder, cliCommand: `${plan.cliCommand}${extraOptions}` }, permit);
  }

  async start(request: Record<string, unknown>, permit: AbortSignal): Promise<string> {
    const { groups } = this.options;
    const groupId = request.groupId === undefined || request.groupId === null ? null : groups.requestedGroup(request.groupId);
    const sessionId = await this.startUngrouped(request, permit);
    if (groupId !== null) {
      groups.move(sessionId, groupId);
    }
    return sessionId;
  }

  private async startUngrouped(request: Record<string, unknown>, permit: AbortSignal): Promise<string> {
    const { folder, newFolder, cli, prompt, model } = request;
    const name = nameFrom(request.name);
    const firstPrompt = prompt === undefined || prompt === null || prompt === "" ? undefined : promptFrom(prompt, MAX_FIRST_PROMPT_CHARS);
    if (!isPhoneAi(cli)) {
      throw new PhoneError("badRequest", "The AI is claude, codex or agy");
    }
    const modelAlias = model === undefined || model === null ? undefined : requireClaudeModel(model).alias;
    if (modelAlias !== undefined && cli !== "claude") {
      throw new PhoneError("badRequest", "Only a Claude session can start on a chosen model");
    }
    const isFolderNew = newFolder !== undefined && newFolder !== null;
    const offeredFolder = isFolderNew ? undefined : await this.requireOffered(folder);
    if (!(await this.options.installedClis()).includes(cli)) {
      throw new PhoneError("cliNotInstalled", "That AI isn't installed on the computer");
    }
    const { sessionId, cliCommand } = await this.newLaunch(cli, name, firstPrompt, modelAlias);
    const launchIn = async (startFolder: string): Promise<void> => {
      await this.launch({ sessionId, ai: cli, name, folder: startFolder, cliCommand }, permit);
      if (firstPrompt !== undefined) {
        this.options.screenNeeds.expectChat(sessionId);
      }
    };
    if (offeredFolder !== undefined) {
      await launchIn(offeredFolder);
      return sessionId;
    }
    const madeFolder = await this.makeFolder(newFolder, permit);
    try {
      await launchIn(madeFolder);
    } catch (error) {
      // Only an empty folder goes, so the same name works again.
      await fs.promises.rmdir(madeFolder).catch(() => undefined);
      throw error;
    }
    return sessionId;
  }

  private describe(sessionId: string, saved: SnapshotSession | undefined, group: SnapshotGroup | undefined, hosted: HostedSession | undefined): PhoneSession {
    const ai = hosted?.cli ?? saved?.cli;
    const phoneAi = isPhoneAi(ai) ? ai : "claude";
    const isLaunchIdKept = hosted !== undefined && isCliLaunchId(hosted.launchId);
    const takeOver = this.options.takeOverOf(sessionId, hosted !== undefined);
    const context = this.options.contexts.of(sessionId);
    const model = this.options.models.of(sessionId);
    const hostSession = hosted === undefined ? undefined : this.options.host.sessionOf(hosted.sessionId);
    return {
      sessionId,
      ...(isLaunchIdKept ? { launchId: hosted.launchId } : {}),
      title: saved?.title ?? hosted?.name ?? NEW_SESSION_TITLES[phoneAi],
      group: group?.title ?? null,
      groupId: group?.groupId ?? null,
      ...(saved?.parentSessionId && group?.groupId == null ? { parentSessionId: saved.parentSessionId } : {}),
      status: saved?.status ?? null,
      ai: phoneAi,
      folder: hosted?.cwd ?? saved?.folder ?? null,
      state: this.stateOf(sessionId, saved, hosted !== undefined),
      isHosted: hosted !== undefined,
      ...(hostSession !== undefined && this.options.asks.isWaiting(hostSession) ? { needsAnswer: true } : {}),
      ...(hostSession !== undefined && this.options.screenNeeds.isNeeded(hostSession) ? { needsScreen: true } : {}),
      ...(this.options.compactions.isCompacting(sessionId) ? { isCompacting: true } : {}),
      ...(context === undefined ? {} : { context }),
      ...(model === undefined ? {} : { model }),
      ...(takeOver === undefined ? {} : { takeOver }),
    };
  }

  // The sidebar's states hold only while the VS Code window that sent them is open.
  private stateOf(sessionId: string, saved: SnapshotSession | undefined, isHosted: boolean): PhoneSession["state"] {
    const publisherPid = this.options.snapshot()?.publisherPid;
    const sidebarState = publisherPid !== undefined && isProcessAlive(publisherPid) ? saved?.state : undefined;
    const liveStatus = this.options.watch.statusOf(sessionId);
    const isRunning = isHosted || liveStatus !== undefined || (sidebarState !== undefined && sidebarState !== "suspended");
    if (!isRunning) {
      return "suspended";
    }
    if (liveStatus === "busy" || (liveStatus === undefined && sidebarState === "working")) {
      return "working";
    }
    const isReady = sidebarState === undefined ? this.options.watch.isReady(sessionId) : sidebarState === "ready";
    return isReady ? "ready" : "idle";
  }

  private hostedIdOf(session: PhoneSession): string {
    const { host, watch } = this.options;
    const hosted = host.hostedSessions().find((candidate) => watch.currentIdOf(candidate) === session.sessionId);
    if (hosted === undefined) {
      throw session.state === "suspended"
        ? new PhoneError("notRunning", "The session is suspended. Resume it first.")
        : new PhoneError("notHosted", "The session runs outside the host, so the phone can only read it");
    }
    return hosted.sessionId;
  }

  private recentFolders(): string[] {
    return (this.options.snapshot()?.recentFolders ?? []).filter(isLocalFolder);
  }

  private projectFolders(): Promise<ProjectFolders> {
    return findProjectFolders(this.options.snapshot()?.mainFolders ?? []);
  }

  private async requireOffered(folder: unknown): Promise<string> {
    const isOffered = typeof folder === "string" && (this.recentFolders().includes(folder) || (await this.projectFolders()).projects.includes(folder));
    if (!isOffered) {
      throw new PhoneError("folderNotOffered", "Pick one of the offered folders");
    }
    return folder;
  }

  private async makeFolder(newFolder: unknown, permit: AbortSignal): Promise<string> {
    const { place, name } = (newFolder ?? {}) as { place?: unknown; name?: unknown };
    if (typeof name !== "string" || safeFileName(name) !== name || /^[-.$]/.test(name)) {
      throw new PhoneError("badRequest", "Windows can't use that folder name");
    }
    if (typeof place !== "string" || !(await this.projectFolders()).places.includes(place)) {
      throw new PhoneError("folderNotOffered", "Pick one of the offered places");
    }
    permit.throwIfAborted();
    const folder = path.join(place, name);
    try {
      await fs.promises.mkdir(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new PhoneError("folderExists", "There already is a folder with that name");
      }
      throw new PhoneError("folderNotMade", "The computer couldn't make that folder");
    }
    return folder;
  }

  // After /clear the phone can still know the old id, so the host's own session is looked up.
  private currentIdOf(hostSession: HostSession): string {
    const hosted = hostSession.describe();
    return hosted === undefined ? "" : this.options.watch.currentIdOf(hosted);
  }

  // As of the last check.
  private isAskingInTerminal(hostSession: HostSession): boolean {
    return this.options.watch.isAsking(this.currentIdOf(hostSession));
  }

  private async typeInTurn(hostSession: HostSession, prompt: string, permit: AbortSignal, probeWaitMs?: number): Promise<boolean> {
    return (await this.typeWhenNotAsked(hostSession, permit, (typing) => typePrompt(typing, prompt, probeWaitMs))) === true;
  }

  // An Enter typed after Claude asks something could answer it, so a new question stops the typing. Undefined when Claude asks already.
  private typeWhenNotAsked<Result>(hostSession: HostSession, permit: AbortSignal, type: (typing: Typing) => Promise<Result>): Promise<Result | undefined> {
    return this.inTurn(hostSession, async () => {
      const askCount = hostSession.askCount;
      const signal = {
        get aborted(): boolean {
          return permit.aborted || hostSession.askCount !== askCount;
        },
      };
      if (this.options.asks.isWaiting(hostSession)) {
        return undefined;
      }
      // An earlier prompt in the queue can have started a turn that asks something, so the check runs here, right before typing.
      // AskUserQuestion's typed answer field echoes text like the prompt box, and the Enter would answer it.
      await this.options.watch.check();
      return this.isAskingInTerminal(hostSession) ? undefined : type({ session: hostSession, signal });
    });
  }

  // Work that waits for its own turn here would never end.
  async inTurn<Result>(hostSession: HostSession, work: () => Promise<Result>): Promise<Result> {
    const earlier = this.typingBySession.get(hostSession) ?? Promise.resolve();
    const turn = earlier.catch(() => undefined).then(work);
    this.typingBySession.set(hostSession, turn);
    try {
      return await turn;
    } finally {
      if (this.typingBySession.get(hostSession) === turn) {
        this.typingBySession.delete(hostSession);
      }
    }
  }

  // After /clear the host still runs the new session under the old one's id, which the old one needs back to resume.
  private freeHostedId(sessionId: string): void {
    const { host, watch } = this.options;
    const holder = host.hostedSessions().find((hosted) => hosted.sessionId === sessionId);
    if (holder !== undefined && watch.currentIdOf(holder) !== sessionId) {
      host.renameSession(sessionId, watch.currentIdOf(holder));
    }
  }

  private async resumeCommand({ ai, sessionId }: PhoneSession): Promise<string> {
    const commands: Record<PhoneAi, () => Promise<string | undefined>> = {
      claude: async () => `claude --resume ${quoteForShell(sessionId)}`,
      codex: async () => resumeCodexCommand(sessionId),
      agy: async () => resumeAgyCommand(await this.requireAgyCommand(), sessionId),
    };
    const command = await commands[ai]();
    if (command === undefined) {
      throw new PhoneError("notFound", "The session can't be resumed");
    }
    return command;
  }

  private async newLaunch(
    ai: PhoneAi,
    name: string | undefined,
    prompt: string | undefined,
    modelAlias: string | undefined,
  ): Promise<{ sessionId: string; cliCommand: string }> {
    const promptArgument = prompt === undefined ? "" : ` ${firstPromptArgument(prompt)}`;
    switch (ai) {
      case "claude": {
        const sessionId = randomUUID();
        return { sessionId, cliCommand: `${newSessionCommand(sessionId, name, undefined)}${modelArgument(modelAlias)}${promptArgument}` };
      }
      case "codex":
        return { sessionId: `${CODEX_LAUNCH_ID_PREFIX}${randomUUID()}`, cliCommand: `${NEW_CODEX_SESSION_COMMAND}${promptArgument}` };
      case "agy": {
        const promptFlag = prompt === undefined ? "" : " -i";
        const cliCommand = `${await this.requireAgyCommand()}${promptFlag}${promptArgument}`;
        return { sessionId: `${AGY_LAUNCH_ID_PREFIX}${randomUUID()}`, cliCommand };
      }
    }
  }

  private async requireAgyCommand(): Promise<string> {
    const agyCommand = await this.options.agyCommand();
    if (agyCommand === undefined) {
      throw new PhoneError("cliNotInstalled", "Antigravity isn't installed on the computer");
    }
    return agyCommand;
  }

  private async launch(
    start: { sessionId: string; ai: PhoneAi; name: string | undefined; folder: string; cliCommand: string },
    permit: AbortSignal,
  ): Promise<void> {
    const { sessionId, ai, name, folder, cliCommand } = start;
    const loginShell = resolveLoginShell(process.platform, process.env, fs.existsSync);
    if (loginShell === undefined) {
      throw new PhoneError("cliNotInstalled", "Git Bash isn't installed on the computer");
    }
    const cli = ai === "claude" ? undefined : ai;
    const env = { ...this.options.launchEnvironment, ...cliEnvOf(cli), [SESSION_ID_ENV_VAR]: sessionId };
    try {
      await this.options.host.startSession({ sessionId, cli, name, cwd: folder, ...hostedProgram(loginShell, loginShellArgs(cliCommand), env) }, permit);
    } catch (error) {
      if (error instanceof HostRefusal && error.reason === "alreadyRunning") {
        throw new PhoneError("alreadyRunning", "The session is already running");
      }
      throw error;
    }
  }
}
