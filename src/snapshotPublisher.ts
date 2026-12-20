import * as vscode from "vscode";
import { hostDir, readHostEndpoint } from "../host/src/hostEndpoint";
import { SidebarSnapshot } from "../host/src/protocol";
import { askHost } from "./hostedSessions";
import { isMobileOn } from "./hostLaunch";

const PUBLISH_DELAY_MS = 500;

export class SnapshotPublisher implements vscode.Disposable {
  private publishTimer: NodeJS.Timeout | undefined;
  private lastPublished: string | undefined;

  constructor(private readonly currentSnapshot: () => SidebarSnapshot, private readonly log: (message: string) => void) {}

  // Sidebar changes arrive in bursts, so one snapshot follows the burst.
  schedule(): void {
    if (!isMobileOn()) {
      return;
    }
    clearTimeout(this.publishTimer);
    this.publishTimer = setTimeout(() => void this.publish(), PUBLISH_DELAY_MS);
  }

  async publish(): Promise<void> {
    const hostPid = (await readHostEndpoint(hostDir()))?.pid;
    if (hostPid === undefined) {
      return;
    }
    const snapshot = this.currentSnapshot();
    const published = JSON.stringify([hostPid, snapshot]);
    if (published === this.lastPublished) {
      return;
    }
    try {
      await askHost({ type: "publish", snapshot });
      this.lastPublished = published;
    } catch (error) {
      this.log(`The host did not take the sidebar snapshot: ${String(error)}`);
    }
  }

  dispose(): void {
    clearTimeout(this.publishTimer);
  }
}
