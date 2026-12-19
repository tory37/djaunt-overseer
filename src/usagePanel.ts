import * as crypto from "crypto";
import * as vscode from "vscode";
import { UsageMonitor } from "./usageMonitor";
import { usageHtml } from "./usageWebview";

export const USAGE_PANEL_VIEW_ID = "overseer.usage";
const USAGE_SETTING = "overseer.views.usage";

export class UsagePanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private readonly viewDisposables: vscode.Disposable[] = [];
  private watch: vscode.Disposable | undefined;
  private isRefreshing = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly monitor: UsageMonitor,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.dispose();
    this.view = view;
    const mediaRoot = vscode.Uri.joinPath(this.extensionUri, "media");
    const { webview } = view;
    webview.options = { enableScripts: true, localResourceRoots: [mediaRoot] };
    webview.html = usageHtml(crypto.randomBytes(16).toString("base64"), webview.cspSource, webview.asWebviewUri(mediaRoot).toString());
    this.viewDisposables.push(
      webview.onDidReceiveMessage((message) => {
        if (message?.type === "ready") {
          this.postState();
        }
      }),
      this.monitor.onDidChange(() => this.postState()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(USAGE_SETTING)) {
          this.syncVisibility();
        }
      }),
      view.onDidChangeVisibility(() => this.syncVisibility()),
      view.onDidDispose(() => this.dispose()),
    );
    this.syncVisibility();
  }

  async refresh(): Promise<void> {
    if (!this.watch || this.isRefreshing) {
      return;
    }
    this.isRefreshing = true;
    this.postState();
    try {
      await this.monitor.refresh();
    } finally {
      this.isRefreshing = false;
      this.postState();
    }
  }

  private syncVisibility(): void {
    if (!this.view?.visible || !vscode.workspace.getConfiguration().get<boolean>(USAGE_SETTING, true)) {
      this.stopWatching();
      return;
    }
    this.watch ??= this.monitor.watch();
    this.postState();
  }

  private postState(): void {
    if (!this.view) {
      return;
    }
    this.view.description = this.isRefreshing ? "Refreshing…" : undefined;
    if (this.watch) {
      void this.view.webview.postMessage({ type: "state", usage: this.monitor.usage, refreshing: this.isRefreshing });
    }
  }

  private stopWatching(): void {
    this.watch?.dispose();
    this.watch = undefined;
  }

  dispose(): void {
    this.stopWatching();
    this.viewDisposables.forEach((disposable) => disposable.dispose());
    this.viewDisposables.length = 0;
    this.view = undefined;
  }
}
