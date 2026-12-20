import * as vscode from "vscode";
import { GroupEdit, TakeOverNotice } from "../host/src/protocol";
import { askHost, hostedSession, PhoneChanges, readPhoneChanges } from "./hostedSessions";
import { isMobileOn } from "./hostLaunch";
import { replaceTakenOverTab } from "./terminals";

export const CANCEL_TAKE_OVER_COMMAND = "overseer.cancelTakeOver";
const CHECK_INTERVAL_MS = 3_000;
const NO_CHANGES: PhoneChanges = { takeOvers: [], removedSessionIds: [], groupEdits: [] };
// The window that had the old tab goes first.
const CHECKS_BEFORE_ANOTHER_WINDOW_OPENS = 2;

function keyOf({ sessionId, stage }: TakeOverNotice): string {
  return `${stage} ${sessionId}`;
}

// Shows what a phone does to sessions of this computer: a wait in the status bar, a hosted tab in place of the old one, no row for a removed one, and the groups as the phone made them.
export class TakeOverWatcher implements vscode.Disposable {
  private readonly statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  private readonly listeners: vscode.Disposable[];
  private readonly timer: NodeJS.Timeout;
  // Also of closed terminals, because the old tab closes before this window hears of the take over.
  private readonly terminalPids = new Set<number>();
  private checksByFinishedKey = new Map<string, number>();
  private handledKeys: Set<string> | undefined;
  private waiting: TakeOverNotice[] = [];
  private isChecking = false;

  constructor(
    private readonly log: (message: string) => void,
    private readonly removeRows: (sessionIds: string[]) => Promise<void>,
    private readonly editGroups: (edits: GroupEdit[]) => Promise<void>,
  ) {
    this.statusBarItem.name = "Overseer Mobile take over";
    this.statusBarItem.command = CANCEL_TAKE_OVER_COMMAND;
    vscode.window.terminals.forEach((terminal) => void this.rememberPid(terminal));
    this.listeners = [
      vscode.window.onDidOpenTerminal((terminal) => void this.rememberPid(terminal)),
      vscode.commands.registerCommand(CANCEL_TAKE_OVER_COMMAND, () => this.cancel()),
    ];
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
  }

  async check(): Promise<void> {
    if (this.isChecking) {
      return;
    }
    this.isChecking = true;
    try {
      const changes = isMobileOn() ? await readPhoneChanges() : NO_CHANGES;
      if (changes !== undefined) {
        await this.tryTo("edit the groups", () => this.makeGroupEdits(changes.groupEdits));
        await this.tryTo("remove the sessions", () => this.removeSessions(changes.removedSessionIds));
        await this.tryTo("show the take overs", () => this.showTakeOvers(changes.takeOvers));
      }
    } catch (error) {
      this.log(`Reading a phone's changes failed: ${String(error)}`);
    } finally {
      this.isChecking = false;
    }
  }

  dispose(): void {
    clearInterval(this.timer);
    this.listeners.forEach((listener) => listener.dispose());
    this.statusBarItem.dispose();
  }

  // One kind of change that keeps failing must not hold up the others.
  private async tryTo(what: string, step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.log(`Couldn't ${what} as a phone asked: ${String(error)}`);
    }
  }

  private async showTakeOvers(notices: TakeOverNotice[]): Promise<void> {
    this.showProgress(notices);
    await this.handleFinished(notices.filter(({ stage }) => stage === "done" || stage === "failed"));
  }

  // The host forgets them only once the rows are gone, so a window that closes in between leaves them to the next one.
  private async removeSessions(sessionIds: string[]): Promise<void> {
    if (sessionIds.length > 0) {
      await this.removeRows(sessionIds);
      await askHost({ type: "forgetRemoved", sessionIds });
    }
  }

  private async makeGroupEdits(edits: GroupEdit[]): Promise<void> {
    if (edits.length > 0) {
      await this.editGroups(edits);
      await askHost({ type: "forgetGroupEdits", editIds: edits.map(({ editId }) => editId) });
    }
  }

  private async rememberPid(terminal: vscode.Terminal): Promise<void> {
    const pid = await terminal.processId;
    if (pid !== undefined) {
      this.terminalPids.add(pid);
    }
  }

  private showProgress(notices: TakeOverNotice[]): void {
    this.waiting = notices.filter(({ stage }) => stage === "waiting");
    const running = notices.filter(({ stage }) => stage === "running");
    const [shown] = [...running, ...this.waiting];
    if (shown === undefined) {
      this.statusBarItem.hide();
      return;
    }
    const count = running.length + this.waiting.length;
    const what = count === 1 ? `"${shown.title}"` : `${count} sessions`;
    const isRunning = running.length > 0;
    this.statusBarItem.text = isRunning ? `$(sync~spin) Your phone takes over ${what}` : `$(watch) Your phone waits for ${what}`;
    this.statusBarItem.tooltip = isRunning
      ? "The session ends here and goes on in a tab that your phone can use too."
      : "When it finishes, the session moves to a tab that your phone can use too. Click to cancel.";
    this.statusBarItem.show();
  }

  // What finished before this window opened is old news.
  private async handleFinished(finished: TakeOverNotice[]): Promise<void> {
    const keys = new Set(finished.map(keyOf));
    const handledKeys = new Set([...(this.handledKeys ?? keys)].filter((key) => keys.has(key)));
    this.handledKeys = handledKeys;
    this.checksByFinishedKey = new Map([...this.checksByFinishedKey].filter(([key]) => keys.has(key)));
    for (const notice of finished.filter((candidate) => !handledKeys.has(keyOf(candidate)))) {
      const key = keyOf(notice);
      const checkCount = (this.checksByFinishedKey.get(key) ?? 0) + 1;
      this.checksByFinishedKey.set(key, checkCount);
      const isOldTabHere = notice.launchPids.some((pid) => this.terminalPids.has(pid));
      const isNextInLine = notice.windowPid === process.pid && checkCount > CHECKS_BEFORE_ANOTHER_WINDOW_OPENS;
      if (isOldTabHere || isNextInLine) {
        handledKeys.add(key);
        await this.tell(notice, isOldTabHere);
      }
    }
  }

  private async tell({ sessionId, title, stage, message, launchPids }: TakeOverNotice, isOldTabHere: boolean): Promise<void> {
    if (stage === "failed") {
      void vscode.window.showWarningMessage(`Overseer Mobile: your phone couldn't take over "${title}". ${message ?? ""}`);
      return;
    }
    const isShownElsewhere = !isOldTabHere && (hostedSession(sessionId)?.clientPids.length ?? 0) > 0;
    const tab = isShownElsewhere ? undefined : await replaceTakenOverTab(sessionId, title, launchPids);
    if (tab !== undefined) {
      void vscode.window.showInformationMessage(
        `Overseer Mobile: your phone took over "${title}". The old tab ended, and the same chat goes on in a new one that you and your phone can both use.`,
      );
    }
  }

  private async cancel(): Promise<void> {
    const [first, ...others] = this.waiting;
    if (first === undefined) {
      void vscode.window.showInformationMessage("Overseer Mobile: no take over is waiting.");
      return;
    }
    const picks = this.waiting.map(({ title, sessionId }) => ({ label: title, sessionId }));
    const pick = others.length === 0 ? picks[0] : await vscode.window.showQuickPick(picks, { placeHolder: "Keep which session on this computer?" });
    if (pick === undefined) {
      return;
    }
    try {
      await askHost({ type: "cancelTakeOver", sessionId: pick.sessionId });
      // Whoever cancels here needs no message that it was cancelled.
      this.handledKeys?.add(`failed ${pick.sessionId}`);
    } catch (error) {
      void vscode.window.showErrorMessage(`Overseer Mobile: the take over wasn't cancelled. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}