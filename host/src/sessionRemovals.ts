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
  private readonly endingIds = new Set<string>();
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
    await this.options.checkSessions();
    const id = this.options.sessions.find(sessionId).sessionId;
    await this.options.takeOvers.inTurn(id, () => this.removeInTurn(id, permit));
  }

  pendingIds(): string[] {
    return this.removedIds;
  }

  // A session that runs again was opened again, so its row must stay.
  forgetReopened(isRunning: (sessionId: string) => boolean): void {
    const reopenedIds = this.removedIds.filter((sessionId) => !this.endingIds.has(sessionId) && isRunning(sessionId));
    if (reopenedIds.length > 0) {
      this.forget(reopenedIds);
    }
  }

  forget(sessionIds: string[]): void {
    this.save(this.removedIds.filter((removedId) => !sessionIds.includes(removedId)));
  }

  private async removeInTurn(sessionId: string, permit: AbortSignal): Promise<void> {
    const { sessions, takeOvers, checkSessions } = this.options;
    const session = sessions.find(sessionId);
    takeOvers.cancel(sessionId);
    permit.throwIfAborted();
    const ids = [sessionId, ...(session.launchId === undefined ? [] : [session.launchId])];
    ids.forEach((id) => this.endingIds.add(id));
    try {
      if (session.isHosted) {
        await sessions.end(sessionId);
      } else if (session.state !== "suspended") {
        await this.endOutside(session, permit);
      }
      // At once: a host that waits for its last session to end stops now.
      this.save([...this.removedIds, ...ids]);
      await checkSessions();
    } finally {
      ids.forEach((id) => this.endingIds.delete(id));
    }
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

  // The session has ended already, so a file that can't be written only costs the memory of it at the next start.
  private save(removedIds: string[]): void {
    this.removedIds = [...new Set(removedIds)];
    try {
      writePrivateJson(this.options.file, this.removedIds);
    } catch (error) {
      this.options.log(`the removed sessions could not be saved: ${error instanceof Error ? error.name : "unknown"}`);
    }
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
