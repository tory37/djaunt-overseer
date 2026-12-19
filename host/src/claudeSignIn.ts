import { ChildProcess, execFile, spawn } from "child_process";
import { randomUUID } from "crypto";
import * as os from "os";
import * as path from "path";
import { withoutParentAppEnv } from "./hiddenStart";
import { PhoneError } from "./phoneProtocol";

const LINK_WAIT_MS = 20_000;
const CODE_WAIT_MS = 45_000;
const LINK = /https:\/\/\S+(?=\s)/;
const LINK_HOSTS = new Set(["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com"]);
const CODE = /^[\w.~-]{1,2000}#[\w.~-]{1,2000}$/;
const BATCH_FILE = /\.(cmd|bat)$/i;

export interface SignInProgram {
  file: string;
  args: string[];
}

export interface SignInLink {
  signInId: string;
  url: string;
}

interface SignIn {
  phoneId: string;
  signInId: string;
  program: ChildProcess;
  ended: Promise<number | null>;
  expiry: NodeJS.Timeout;
}

export interface ClaudeSignInOptions {
  findProgram: () => Promise<SignInProgram>;
  lifetimeMs: number;
}

function startProgram({ file, args }: SignInProgram): ChildProcess {
  // On the phone's request nobody sits at the computer, so Claude gets a browser that does nothing.
  const env = { ...withoutParentAppEnv(process.env), BROWSER: "true" };
  const isBatchFile = BATCH_FILE.test(file);
  return spawn(isBatchFile ? `"${file}"` : file, args, { cwd: os.homedir(), env, windowsHide: true, shell: isBatchFile, stdio: ["pipe", "pipe", "ignore"] });
}

// A batch file runs Claude in a program of its own, which neither its shell's end nor a closed input would stop.
function endWithChildren(program: ChildProcess): void {
  if (process.platform === "win32" && program.pid !== undefined && program.exitCode === null) {
    const taskkillPath = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    execFile(taskkillPath, ["/pid", String(program.pid), "/t", "/f"], { windowsHide: true }, () => program.kill());
  } else {
    program.kill();
  }
}

function linkIn(output: string): string | undefined {
  const link = LINK.exec(output)?.[0];
  return link !== undefined && URL.canParse(link) && LINK_HOSTS.has(new URL(link).hostname) ? link : undefined;
}

function linkFrom(program: ChildProcess, ended: Promise<unknown>): Promise<string | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), LINK_WAIT_MS);
    const finish = (link: string | undefined): void => {
      clearTimeout(timer);
      resolve(link);
    };
    let output = "";
    program.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      output = (output + chunk).slice(-8_000);
      const link = linkIn(output);
      if (link !== undefined) {
        finish(link);
      }
    });
    void ended.then(() => finish(undefined));
  });
}

// Runs Claude's own sign-in for a phone: its link goes to the phone, and the code from that page comes back.
// What Claude prints and the code are never logged.
export class ClaudeSignIn {
  private current: SignIn | undefined;

  constructor(private readonly options: ClaudeSignInOptions) {}

  async start(phoneId: string, permit: AbortSignal): Promise<SignInLink> {
    const found = await this.options.findProgram().catch(() => undefined);
    if (found === undefined) {
      throw new PhoneError("cliNotInstalled", "Claude isn't installed on the computer");
    }
    permit.throwIfAborted();
    this.cancel();
    const program = startProgram(found);
    program.stdin?.on("error", () => undefined);
    const ended = new Promise<number | null>((resolve) => {
      program.once("exit", resolve);
      program.once("error", () => resolve(null));
    });
    const signInId = randomUUID();
    const expiry = setTimeout(() => this.cancel(signInId), this.options.lifetimeMs);
    const signIn: SignIn = { phoneId, signInId, program, ended, expiry };
    this.current = signIn;
    void ended.then(() => this.forget(signIn));
    const url = await linkFrom(program, ended);
    if (url === undefined || permit.aborted) {
      this.cancel(signInId);
      permit.throwIfAborted();
      throw new PhoneError("signInFailed", "Claude gave no sign-in link. Try again.");
    }
    return { signInId, url };
  }

  async finish(phoneId: string, request: Record<string, unknown>, permit: AbortSignal): Promise<void> {
    const signIn = this.current;
    if (signIn === undefined || signIn.signInId !== request.signInId || signIn.phoneId !== phoneId) {
      throw new PhoneError("signInFailed", "That sign-in is over. Start a new one.");
    }
    const code = typeof request.code === "string" ? request.code.trim() : "";
    if (!CODE.test(code)) {
      throw new PhoneError("codeIncomplete", "That isn't the whole code. Copy all of it, including the # in the middle.");
    }
    permit.throwIfAborted();
    signIn.program.stdin?.write(`${code}\n`);
    const timer = setTimeout(() => this.cancel(signIn.signInId), CODE_WAIT_MS);
    const exitCode = await signIn.ended;
    clearTimeout(timer);
    if (exitCode !== 0) {
      throw new PhoneError("signInFailed", "Claude didn't accept the code. Start again to get a new one.");
    }
  }

  // Without an id it ends whichever sign-in is running.
  cancel(signInId = this.current?.signInId): void {
    const signIn = this.current;
    if (signIn !== undefined && signIn.signInId === signInId) {
      this.forget(signIn);
      endWithChildren(signIn.program);
    }
  }

  cancelOf(phoneId: string): void {
    if (this.current?.phoneId === phoneId) {
      this.cancel();
    }
  }

  private forget(signIn: SignIn): void {
    clearTimeout(signIn.expiry);
    if (this.current === signIn) {
      this.current = undefined;
    }
  }
}
