import { isProcessAlive } from "../../src/processTable";

// The tab each VS Code window has in front of someone who is using it right now.
export class DeskPresence {
  private readonly tabPidByWindowPid = new Map<number, number>();

  setFrontTab(windowPid: number, tabPid: number | null): void {
    if (tabPid === null) {
      this.tabPidByWindowPid.delete(windowPid);
    } else {
      this.tabPidByWindowPid.set(windowPid, tabPid);
    }
  }

  get isSomeoneThere(): boolean {
    return this.frontTabPids().length > 0;
  }

  isAnyInFront(tabPids: number[]): boolean {
    return this.frontTabPids().some((tabPid) => tabPids.includes(tabPid));
  }

  private frontTabPids(): number[] {
    for (const windowPid of this.tabPidByWindowPid.keys()) {
      if (!isProcessAlive(windowPid)) {
        this.tabPidByWindowPid.delete(windowPid);
      }
    }
    return [...this.tabPidByWindowPid.values()];
  }
}