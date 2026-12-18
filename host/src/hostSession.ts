import * as pty from "node-pty";
import { HostedSession, HostMessage, SessionLaunch, TerminalSize } from "./protocol";
import { ScreenMirror } from "./screenMirror";
import { withoutTerminalReplies } from "./terminalReplies";

const CLIENT_BACKLOG_LIMIT_BYTES = 4 * 1024 * 1024;
const PAUSE_AT_UNPARSED_CHARS = 1024 * 1024;
const RESUME_AT_UNPARSED_CHARS = 256 * 1024;
const TERMINAL_NAME = "xterm-256color";

interface WindowsPtyInternals {
  _agent?: { _conoutSocketWorker?: { dispose(): void } };
}

// node-pty stops this worker only in kill(), so a program that exits by itself would leave a thread behind.
function releaseOutputWorker(terminal: pty.IPty): void {
  (terminal as unknown as WindowsPtyInternals)._agent?._conoutSocketWorker?.dispose();
}

export interface SessionClient {
  readonly pid: number;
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

export class HostSession {
  private readonly terminal: pty.IPty;
  private readonly mirror: ScreenMirror;
  private readonly feeds = new Map<SessionClient, ClientFeed>();
  private sizeOwner: SessionClient | undefined;
  private size: TerminalSize;
  private unparsedChars = 0;
  private isPaused = false;
  private hasExited = false;

  constructor(private readonly launch: SessionLaunch, onEnded: () => void) {
    this.size = { cols: launch.cols, rows: launch.rows };
    this.terminal = pty.spawn(launch.file, launch.args, {
      name: TERMINAL_NAME,
      cwd: launch.cwd,
      env: { ...process.env, ...launch.env },
      ...this.size,
    });
    this.mirror = new ScreenMirror(this.size, (reply) => this.replyWhenAlone(reply));
    this.terminal.onData((output) => this.receiveOutput(output));
    this.terminal.onExit(({ exitCode }) => {
      this.hasExited = true;
      releaseOutputWorker(this.terminal);
      this.mirror.snapshot((screen) => {
        this.feeds.forEach((feed, client) => {
          if (feed.state === "lagging") {
            client.send({ type: "screen", data: screen });
          }
          client.send({ type: "exit", exitCode });
        });
        this.feeds.clear();
        this.mirror.dispose();
        onEnded();
      });
    });
  }

  describe(): HostedSession {
    return {
      sessionId: this.launch.sessionId,
      cli: this.launch.cli,
      pid: this.terminal.pid,
      cwd: this.launch.cwd,
      clientPids: [...this.feeds.keys()].map((client) => client.pid),
      ...this.size,
    };
  }

  end(): void {
    if (!this.hasExited) {
      this.terminal.kill();
    }
  }

  attach(client: SessionClient): void {
    this.feeds.set(client, { state: "lagging", outputAfterScreen: [] });
    if (this.sizeOwner === undefined) {
      this.giveSizeTo(client);
    }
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
    if (typed !== "" && this.sizeOwner !== client) {
      this.giveSizeTo(client);
    }
    const acceptedInput = this.sizeOwner === client ? input : typed;
    if (acceptedInput !== "" && !this.hasExited) {
      this.terminal.write(acceptedInput);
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
    this.terminal.resize(size.cols, size.rows);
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
    this.unparsedChars += output.length;
    this.mirror.write(output, () => {
      this.unparsedChars -= output.length;
      this.pauseOrResume();
    });
    this.pauseOrResume();
  }

  private pauseOrResume(): void {
    if (!this.isPaused && this.unparsedChars > PAUSE_AT_UNPARSED_CHARS) {
      this.isPaused = true;
      this.terminal.pause();
    } else if (this.isPaused && this.unparsedChars < RESUME_AT_UNPARSED_CHARS) {
      this.isPaused = false;
      this.terminal.resume();
    }
  }

  private replyWhenAlone(reply: string): void {
    if (this.feeds.size === 0 && !this.hasExited) {
      this.terminal.write(reply);
    }
  }
}
