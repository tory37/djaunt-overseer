import * as fs from "fs";
import { writePrivateJson } from "./hostFiles";
import { OutsideClaude, REFUSAL_MESSAGES } from "./outsideClaude";
import { OutsidePrograms } from "./outsidePrograms";
import { PhoneError, PhoneSession } from "./phoneProtocol";
import { PhoneSessions } from "./phoneSessions";
import { isSessionId } from "./protocol";
import { SessionHost } from "./sessionHost";
import { TakeOvers } from "./takeOvers";

const NOTICE = "[Overseer] This session was ended and removed from your phone. Its chat is still saved, so you can resume it.";

export interface SessionRemovalsOptions {
  file: string;
  host: SessionHost;
  sessions: PhoneSessions;
  takeOvers: TakeOvers;
  programs: OutsidePrograms;
  claudeHome: string;
  checkSessions: () => Promise<void>;
  log: (message: string) => void;
}

// The sidebar's list is VS Code's, which can be closed now. A removed session stays hidden here until VS Code has removed its row.
export class SessionRemovals {
  private readonly outside: OutsideClaude;
  private removedIds: string[];

  constructor(private readonly options: SessionRemovalsOptions) {
    this.outside = new OutsideClaude(options.programs, options.claudeHome, "cantEnd");
    this.removedIds = readRemovedIds(options.file);
  }

  isRemoved(sessionId: string): boolean {
    return this.removedIds.includes(sessionId);
  }

  // Ends the session and takes it off the list. The transcript stays.
  async remove(sessionId: string, permit: AbortSignal): Promise<void> {
    const { sessions, takeOvers, checkSessions } = this.options;
    await checkSessions();
    const session = sessions.find(sessionId);
    takeOvers.cancel(session.sessionId);
    permit.throwIfAborted();
    if (session.isHosted) {
      await sessions.end(session.sessionId);
    } else if (session.state !== "suspended") {
      await this.endOutside(session, permit);
    }
    await checkSessions();
    this.save([...this.removedIds, session.sessionId, ...(session.launchId === undefined ? [] : [session.launchId])]);
  }

  // A session that runs in the host again was opened again, so its row must stay.
  pendingIds(hostedIds: string[]): string[] {
    if (hostedIds.some((sessionId) => this.isRemoved(sessionId))) {
      this.forget(hostedIds);
    }
    return this.removedIds;
  }

  forget(sessionIds: string[]): void {
    this.save(this.removedIds.filter((removedId) => !sessionIds.includes(removedId)));
  }

  private async endOutside(session: PhoneSession, permit: AbortSignal): Promise<void> {
    const { identity } = await this.outside.prove(session);
    permit.throwIfAborted();
    const release = this.options.host.reserveSession(session.sessionId);
    try {
      const outcome = await this.outside.end(identity, { mustBeIdle: false, notice: NOTICE });
      if (outcome.kind === "refused" && outcome.reason !== "gone") {
        throw new PhoneError("cantEnd", REFUSAL_MESSAGES[outcome.reason]);
      }
      this.options.log(`a phone ended process ${identity.pid}`);
    } finally {
      release();
    }
  }

  private save(removedIds: string[]): void {
    const uniqueIds = [...new Set(removedIds)];
    writePrivateJson(this.options.file, uniqueIds);
    this.removedIds = uniqueIds;
  }
}

function readRemovedIds(file: string): string[] {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(saved) ? saved.filter(isSessionId) : [];
  } catch {
    return [];
  }
}
