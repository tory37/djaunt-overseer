import * as vscode from "vscode";
import { hostDir, readHostEndpoint } from "../host/src/hostEndpoint";
import { askHost } from "./hostedSessions";
import { isMobileOn } from "./hostLaunch";

// Tells the host which tab someone is using in this window, so Claude asks there and not on a phone.
export class FrontTabPublisher implements vscode.Disposable {
  private readonly listeners: vscode.Disposable[];
  private publishCount = 0;

  constructor(private readonly log: (message: string) => void) {
    this.listeners = [
      vscode.window.onDidChangeActiveTerminal(() => void this.publish()),
      vscode.window.onDidChangeWindowState(() => void this.publish()),
    ];
  }

  async publish(): Promise<void> {
    if (!isMobileOn()) {
      return;
    }
    const publishNumber = ++this.publishCount;
    const { focused, active } = vscode.window.state;
    const tabPid = focused && active ? await vscode.window.activeTerminal?.processId : undefined;
    const isHostThere = (await readHostEndpoint(hostDir())) !== undefined;
    if (!isHostThere || publishNumber !== this.publishCount) {
      return;
    }
    try {
      await askHost({ type: "frontTab", tabPid: tabPid ?? null });
    } catch (error) {
      this.log(`The host did not take the front tab: ${String(error)}`);
    }
  }

  dispose(): void {
    this.listeners.forEach((listener) => listener.dispose());
  }
}
