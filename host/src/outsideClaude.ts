import { claudeArgumentsOf } from "./carriedOptions";
import { ClaudeLiveFile, readClaudeLiveFiles } from "./claudeLiveFiles";
import { EndOptions, EndOutcome, OutsidePrograms, ProgramIdentity, ProgramRefusal } from "./outsidePrograms";
import { PhoneAi, PhoneError, PhoneErrorCode, PhoneSession } from "./phoneProtocol";

const INTERACTIVE_KIND = "interactive";
const TERMINAL_ENTRYPOINT = "cli";

const UNPROVABLE_AIS: Record<Exclude<PhoneAi, "claude">, string> = {
  codex: "GPT sessions on the computer share one background program, so Overseer can't tell which program to end. Use it on the computer.",
  agy: "Antigravity doesn't record which program runs a session, so Overseer can't tell which one to end. Use it on the computer.",
};
export const REFUSAL_MESSAGES: Record<ProgramRefusal, string> = {
  gone: "The session's program ended just now. Try again in a moment.",
  denied: "Windows doesn't let Overseer end that program. It may run as administrator.",
  otherProcess: "Another program now has that session's process id, so nothing was ended.",
  otherChat: "That terminal shows another session now, so nothing was ended.",
  notIdle: "Claude started working again.",
  stillRunning: "The session's program didn't end, so nothing else was started. End it on the computer.",
};

export interface ProvenClaude {
  identity: ProgramIdentity;
  launchPids: number[];
  claudeArguments: string[];
}

// The Claude programs that run outside the host. Nothing here ends one before it is proven to run that session.
export class OutsideClaude {
  constructor(private readonly programs: OutsidePrograms, private readonly claudeHome: string, private readonly refusalCode: PhoneErrorCode) {}

  async prove({ ai, sessionId }: PhoneSession): Promise<ProvenClaude> {
    if (ai !== "claude") {
      throw this.refusal(UNPROVABLE_AIS[ai]);
    }
    const { kind, entrypoint, processStart, pid, file } = await this.liveFileOf(sessionId);
    if (kind !== INTERACTIVE_KIND || entrypoint !== TERMINAL_ENTRYPOINT) {
      throw this.refusal("This session doesn't run in a terminal, so Overseer can't end it.");
    }
    if (processStart === undefined) {
      throw this.refusal("This version of Claude Code doesn't record its process, so Overseer can't prove which program to end.");
    }
    const identity = { pid, processStart, sessionId, liveFile: file };
    const outcome = await this.programs.inspect(identity);
    if (outcome.kind === "refused") {
      throw this.refusal(REFUSAL_MESSAGES[outcome.reason]);
    }
    const { programPath, commandLine, launchPids } = outcome.facts;
    const claudeArguments = claudeArgumentsOf(programPath, commandLine);
    if (claudeArguments === undefined) {
      throw this.refusal("The program with that process id isn't Claude, so nothing was ended.");
    }
    return { identity, launchPids, claudeArguments };
  }

  async liveFileOf(sessionId: string): Promise<ClaudeLiveFile> {
    const liveFiles = (await readClaudeLiveFiles(this.claudeHome)).filter((liveFile) => liveFile.sessionId === sessionId);
    if (liveFiles.length === 0) {
      throw this.refusal("Overseer can't find the program that runs this session.");
    }
    if (liveFiles.length > 1) {
      throw this.refusal("This session is open in two programs on the computer. Close one of them first.");
    }
    return liveFiles[0];
  }

  // A check that broke off says nothing about the program, so only a program that is really gone counts as ended.
  async end(identity: ProgramIdentity, options: EndOptions): Promise<EndOutcome> {
    try {
      return await this.programs.end(identity, options);
    } catch {
      const outcome = await this.programs.inspect(identity);
      const isGone = outcome.kind === "refused" && (outcome.reason === "gone" || outcome.reason === "otherProcess");
      return isGone ? { kind: "ended", isForced: true } : { kind: "refused", reason: "stillRunning" };
    }
  }

  private refusal(message: string): PhoneError {
    return new PhoneError(this.refusalCode, message);
  }
}
