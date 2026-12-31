import { ChildProcess, fork } from "child_process";
import { CODEX_BINARY_NAME } from "../../src/aiChoice";
import { isCliLaunchId } from "../../src/cliProgram";
import { HostRefusal } from "./hostConnection";
import { LaunchScreen } from "./launchScreen";
import { HostedSession, HostMessage, SessionLaunch, TerminalSize } from "./protocol";
import { ScreenMirror, TerminalScreen } from "./screenMirror";
import { HelperReport, HelperRequest, SESSION_HELPER_COMMAND } from "./sessionHelper";
import { withoutTerminalReplies } from "./terminalReplies";

const CLIENT_BACKLOG_LIMIT_BYTES = 4 * 1024 * 1024;
const PROGRAM_EXIT_WAIT_MS = 6_000;
const PROGRAM_EXIT_POLL_MS = 50;
const LOST_HELPER_EXIT_CODE = 1;
const KEPT_ANSWER_TIMES = 50;
// One of the first answers can be the one that started the chat, however long the session goes on.
const KEPT_FIRST_ANSWER_TIMES = 10;
// Enter, also as the kitty keyboard protocol sends it, or a digit that picks a menu row.
const ANSWER_PATTERN = /\r|\x1b\[13(;1)?u|^\d$/;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Windows gives a program 5 seconds to close, and its transcript is not free until then.
async function waitForProgramExit(pid: number): Promise<void> {
  const deadlineMs = Date.now() + PROGRAM_EXIT_WAIT_MS;
  while (isAlive(pid) && Date.now() < deadlineMs) {
    await new Promise((resolve) => setTimeout(resolve, PROGRAM_EXIT_POLL_MS));
  }
}

export interface SessionClient {
  // A phone has no process on this computer.
  readonly pid?: number;
  size: TerminalSize;
  send(message: HostMessage): void;
  backlogBytes(): number;
}

interface ClientFeed {
  state: "live" | "awaitingScreen" | "lagging";
  outputAfterScreen: string[];
}

function isSameSize(first: TerminalSize, second: TerminalSize): boolean {
  return first.cols === second.cols && first.rows === second.rows;
}

export interface HostSessionEvents {
  onEnded: () => void;
  // Someone opened the terminal or typed in it.
  onTerminalUsed: () => void;
  onProblem: (message: string) => void;
}

export class HostSession {
  readonly started: Promise<void>;
  readonly ended: Promise<void>;
  // How often its CLI asked for something, so that a prompt being typed can stop.
  askCount = 0;
  // Who asked it to end, such as "a phone".
  endAskedBy: string | undefined;
  private readonly startedAtMs = Date.now();
  private readonly answeredAtMs: number[] = [];
  private launchScreen: LaunchScreen | undefined;
  private readonly earlierIds = new Set<string>();
  private sessionId: string;
  private markEnded: () => void = () => undefined;
  private isEnding = false;
  private readonly helper: ChildProcess;
  private readonly mirror: ScreenMirror;
  private readonly feeds = new Map<SessionClient, ClientFeed>();
  private sizeOwner: SessionClient | undefined;
  private size: TerminalSize;
  private programPid: number | undefined;
  private exitCode = LOST_HELPER_EXIT_CODE;
  private hasExited = false;

  constructor(private readonly launch: SessionLaunch, helperScript: string, private readonly events: HostSessionEvents) {
    this.sessionId = launch.sessionId;
    if (launch.cli === CODEX_BINARY_NAME && isCliLaunchId(launch.sessionId)) {
      this.launchScreen = new LaunchScreen(() => this.screen());
    }
    this.ended = new Promise((resolve) => (this.markEnded = resolve));
    this.size = { cols: launch.cols, rows: launch.rows };
    this.mirror = new ScreenMirror(this.size, (reply) => this.replyWhenAlone(reply));
    // Windows would end an attached helper with a crashed host, before it could end its own program.
    this.helper = fork(helperScript, [SESSION_HELPER_COMMAND], {
      detached: true,
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    this.started = new Promise((resolve, reject) => {
      this.helper.on("message", (helperReport: HelperReport) => {
        if (helperReport.type === "started") {
          this.programPid = helperReport.pid;
          resolve();
        } else if (helperReport.type === "failed") {
          this.isEnding = true;
          reject(new HostRefusal(helperReport.message, "notStarted"));
        } else {
          this.receiveReport(helperReport);
        }
      });
      this.helper.on("error", (error) => {
        reject(error);
        void this.finish();
      });
      this.helper.on("disconnect", () => {
        reject(new Error("The session's helper process stopped"));
        void this.finish();
      });
    });
    this.started.catch(() => undefined);
    this.tellHelper({ type: "launch", launch });
  }

  describe(): HostedSession | undefined {
    if (this.programPid === undefined) {
      return undefined;
    }
    return {
      sessionId: this.sessionId,
      launchId: this.launch.sessionId,
      startedAtMs: this.startedAtMs,
      ...(isCliLaunchId(this.sessionId) ? { answeredAtMs: [...this.answeredAtMs], ...this.launchScreen?.describe() } : {}),
      cli: this.launch.cli,
      name: this.launch.name,
      pid: this.programPid,
      cwd: this.launch.cwd,
      clientPids: [...this.feeds.keys()].map((client) => client.pid).filter((pid) => pid !== undefined),
      ...this.size,
    };
  }

  describeEnd(): string {
    const cause = this.endAskedBy === undefined ? "by itself, by /exit or with the host" : `because ${this.endAskedBy} asked`;
    return `session ${this.sessionId} ended ${cause}, exit code ${this.exitCode}`;
  }

  get isStopping(): boolean {
    return this.isEnding || this.hasExited;
  }

  wasNamed(sessionId: string): boolean {
    return this.earlierIds.has(sessionId);
  }

  rename(newSessionId: string): void {
    this.earlierIds.add(this.sessionId);
    this.sessionId = newSessionId;
    this.launchScreen = undefined;
  }

  end(askedBy?: string): void {
    this.endAskedBy ??= askedBy;
    this.isEnding = true;
    this.tellHelper({ type: "end" });
  }

  type(input: string): void {
    this.noteAnswer(input);
    this.tellHelper({ type: "input", data: input });
  }

  screen(): Promise<TerminalScreen> {
    return new Promise((resolve) => (this.hasExited ? resolve({ text: "", isPasteBracketed: false }) : this.mirror.readScreen(resolve)));
  }

  attach(client: SessionClient): void {
    this.feeds.set(client, { state: "lagging", outputAfterScreen: [] });
    this.events.onTerminalUsed();
    this.giveSizeTo(client);
    this.redraw(client);
  }

  detach(client: SessionClient): void {
    this.feeds.delete(client);
    if (this.sizeOwner !== client) {
      return;
    }
    this.sizeOwner = undefined;
    const remainingClient = [...this.feeds.keys()].at(-1);
    if (remainingClient !== undefined) {
      this.giveSizeTo(remainingClient);
    }
  }

  receiveInput(client: SessionClient, input: string): void {
    const typed = withoutTerminalReplies(input);
    if (typed !== "") {
      this.events.onTerminalUsed();
    }
    if (typed !== "" && this.sizeOwner !== client) {
      this.giveSizeTo(client);
    }
    this.noteAnswer(typed);
    const acceptedInput = this.sizeOwner === client ? input : typed;
    if (acceptedInput !== "") {
      this.tellHelper({ type: "input", data: acceptedInput });
    }
  }

  resizeClient(client: SessionClient, size: TerminalSize): void {
    client.size = size;
    if (this.sizeOwner === client) {
      this.applySize(size);
    } else {
      this.giveSizeTo(client);
    }
  }

  clientDrained(client: SessionClient): void {
    if (this.feeds.get(client)?.state === "lagging") {
      this.redraw(client);
    }
  }

  private noteAnswer(input: string): void {
    if (ANSWER_PATTERN.test(input)) {
      this.answeredAtMs.push(Date.now());
      this.answeredAtMs.splice(KEPT_FIRST_ANSWER_TIMES, this.answeredAtMs.length - KEPT_ANSWER_TIMES);
    }
  }

  private giveSizeTo(client: SessionClient): void {
    this.sizeOwner = client;
    if (isSameSize(this.size, client.size)) {
      return;
    }
    this.applySize(client.size);
    this.redraw(client);
  }

  private applySize(size: TerminalSize): void {
    if (this.hasExited || isSameSize(this.size, size)) {
      return;
    }
    this.size = { ...size };
    this.mirror.resize(size);
    this.tellHelper({ type: "resize", ...size });
  }

  private redraw(client: SessionClient): void {
    const feed = this.feeds.get(client);
    if (feed === undefined || feed.state === "awaitingScreen" || this.hasExited) {
      return;
    }
    feed.state = "awaitingScreen";
    feed.outputAfterScreen = [];
    this.mirror.snapshot((screen) => {
      client.send({ type: "screen", data: screen });
      if (feed.outputAfterScreen.length > 0) {
        client.send({ type: "output", data: feed.outputAfterScreen.join("") });
      }
      feed.outputAfterScreen = [];
      feed.state = "live";
    });
  }

  private receiveOutput(output: string): void {
    this.feeds.forEach((feed, client) => {
      if (feed.state === "awaitingScreen") {
        feed.outputAfterScreen.push(output);
      } else if (feed.state === "live" && client.backlogBytes() > CLIENT_BACKLOG_LIMIT_BYTES) {
        feed.state = "lagging";
      } else if (feed.state === "live") {
        client.send({ type: "output", data: output });
      }
    });
    this.mirror.write(output, () => this.tellHelper({ type: "parsed", chars: output.length }));
    this.launchScreen?.noteOutput();
  }

  private receiveReport(helperReport: Exclude<HelperReport, { type: "started" | "failed" }>): void {
    if (helperReport.type === "output") {
      this.receiveOutput(helperReport.data);
    } else if (helperReport.type === "exited") {
      this.exitCode = helperReport.exitCode;
    } else {
      this.events.onProblem(helperReport.message);
    }
  }

  private async finish(): Promise<void> {
    if (this.hasExited) {
      return;
    }
    this.hasExited = true;
    if (this.programPid !== undefined) {
      await waitForProgramExit(this.programPid);
    }
    // VS Code keeps a tab open when its program fails, which an end that someone asked for is not.
    const tabExitCode = this.endAskedBy === undefined ? this.exitCode : 0;
    this.mirror.snapshot((screen) => {
      this.feeds.forEach((feed, client) => {
        if (feed.state === "lagging") {
          client.send({ type: "screen", data: screen });
        }
        client.send({ type: "exit", exitCode: tabExitCode });
      });
      this.feeds.clear();
      this.mirror.dispose();
      this.events.onEnded();
      this.markEnded();
    });
  }

  private replyWhenAlone(reply: string): void {
    if (this.feeds.size === 0) {
      this.tellHelper({ type: "input", data: reply });
    }
  }

  private tellHelper(request: HelperRequest): void {
    if (this.helper.connected) {
      this.helper.send(request, () => undefined);
    }
  }
}