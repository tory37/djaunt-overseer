import * as pty from "node-pty";
import { endLaunchChain } from "./launchChain";
import { SessionLaunch, TerminalSize } from "./protocol";

const PAUSE_AT_UNPARSED_CHARS = 1024 * 1024;
const RESUME_AT_UNPARSED_CHARS = 256 * 1024;
const TERMINAL_NAME = "xterm-256color";

// Windows gives a program 5 seconds to close before it ends it.
const CLOSE_TIMEOUT_MS = 6_000;

export const SESSION_HELPER_COMMAND = "session-helper";

export type HelperRequest =
  | { type: "launch"; launch: SessionLaunch }
  | { type: "input"; data: string }
  | ({ type: "resize" } & TerminalSize)
  | { type: "parsed"; chars: number }
  | { type: "end" };

export type HelperReport =
  | { type: "started"; pid: number }
  | { type: "failed"; message: string }
  | { type: "output"; data: string }
  | { type: "exited"; exitCode: number }
  | { type: "problem"; message: string };

function report(helperReport: HelperReport, onSent: () => void = () => undefined): void {
  if (process.connected) {
    process.send?.(helperReport, undefined, undefined, onSent);
  } else {
    onSent();
  }
}

// Windows ignores the case of a name, but two spellings would both reach the program.
function mergedEnv(hostEnv: NodeJS.ProcessEnv, launchEnv: Record<string, string>): NodeJS.ProcessEnv {
  const launchNames = new Set(Object.keys(launchEnv).map((name) => name.toUpperCase()));
  const isReplaced = (name: string): boolean => process.platform === "win32" && launchNames.has(name.toUpperCase());
  return { ...Object.fromEntries(Object.entries(hostEnv).filter(([name]) => !isReplaced(name))), ...launchEnv };
}

interface WindowsPtyInternals {
  _agent?: { _pty: number; _ptyNative: { kill(ptyId: number, useConptyDll: boolean): void } };
}

// kill() in node-pty also kills every pid it finds up to 5 seconds later, when Windows may have reused one.
function closePseudoConsole(terminal: pty.IPty): void {
  const agent = (terminal as unknown as WindowsPtyInternals)._agent;
  if (agent === undefined) {
    terminal.kill();
  } else {
    agent._ptyNative.kill(agent._pty, false);
  }
}

class HelperTerminal {
  private readonly terminal: pty.IPty;
  private unparsedChars = 0;
  private isPaused = false;
  private hasExited = false;
  private isEnding = false;

  constructor({ file, args, cwd, env, cols, rows, cli }: SessionLaunch) {
    const startedAtMs = Date.now();
    this.terminal = pty.spawn(file, args, { name: TERMINAL_NAME, cwd, env: mergedEnv(process.env, env), cols, rows });
    this.terminal.onData((output) => {
      report({ type: "output", data: output });
      this.countUnparsed(output.length);
    });
    this.terminal.onExit(({ exitCode }) => {
      this.hasExited = true;
      const launchChainEnd = this.isEnding ? endLaunchChain({ pid: this.terminal.pid, startedAtMs, endedAtMs: Date.now() }, cli) : Promise.resolve();
      void launchChainEnd
        .catch((error: unknown) => report({ type: "problem", message: String(error) }))
        .then(() => report({ type: "exited", exitCode }, () => process.exit()));
    });
    report({ type: "started", pid: this.terminal.pid });
  }

  end(): void {
    if (this.hasExited || this.isEnding) {
      return;
    }
    this.isEnding = true;
    closePseudoConsole(this.terminal);
    // A program that was still starting misses the close. node-pty holds its handle until it exits, so its pid is still its own.
    setTimeout(() => {
      if (!this.hasExited) {
        process.kill(this.terminal.pid);
      }
    }, CLOSE_TIMEOUT_MS);
  }

  receive(request: Exclude<HelperRequest, { type: "launch" | "end" }>): void {
    if (request.type === "parsed") {
      this.countUnparsed(-request.chars);
    } else if (this.hasExited || this.isEnding) {
      return;
    } else if (request.type === "input") {
      this.terminal.write(request.data);
    } else {
      this.terminal.resize(request.cols, request.rows);
    }
  }

  private countUnparsed(chars: number): void {
    this.unparsedChars += chars;
    if (!this.isPaused && this.unparsedChars > PAUSE_AT_UNPARSED_CHARS) {
      this.isPaused = true;
      this.terminal.pause();
    } else if (this.isPaused && this.unparsedChars < RESUME_AT_UNPARSED_CHARS) {
      this.isPaused = false;
      this.terminal.resume();
    }
  }
}

function openTerminal(launch: SessionLaunch): HelperTerminal | undefined {
  try {
    return new HelperTerminal(launch);
  } catch (error) {
    report({ type: "failed", message: error instanceof Error ? error.message : String(error) }, () => process.exit());
    return undefined;
  }
}

export function checkTerminalStarts(): Promise<number> {
  return new Promise((resolve) => {
    pty.spawn(process.execPath, ["--version"], {}).onExit(({ exitCode }) => resolve(exitCode));
  });
}

// Windows closes the pseudo-console when this process exits, which frees its conhost.exe.
export function runSessionHelper(): void {
  let terminal: HelperTerminal | undefined;
  process.on("disconnect", () => (terminal === undefined ? process.exit() : terminal.end()));
  // node-pty reports a failed write to a closing terminal as an uncaught error.
  process.on("uncaughtException", (error) => report({ type: "problem", message: String(error.stack ?? error) }));
  process.on("message", (request: HelperRequest) => {
    if (request.type === "end") {
      terminal?.end();
    } else if (request.type === "launch") {
      terminal = openTerminal(request.launch);
    } else {
      terminal?.receive(request);
    }
  });
}