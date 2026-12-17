import * as crypto from "crypto";
import * as vscode from "vscode";
import { comicConversationCss } from "./comicWebviewStyles";
import { CommsMonitor } from "./commsMonitor";
import { OPEN_CONVERSATION_COMMAND, openThreadLog, stopThread } from "./connectActions";
import { CONNECT_SHARED_CSS, CONNECT_SHARED_SCRIPT } from "./connectWebviewStyles";
import { conversationViewState, ConversationViewState } from "./conversationView";
import { LiveSessionMonitor } from "./liveSessions";
import { activeEditorColumn } from "./terminals";

const CONVERSATION_VIEW_TYPE = "overseer.conversation";

type ConversationMessage = { type: "ready" } | { type: "openLog" } | { type: "stop" };

// One editor tab per session pair; opening the same pair again reveals its tab.
export class ConversationPanels implements vscode.Disposable {
  private readonly panelsByConversationId = new Map<string, vscode.WebviewPanel>();
  private readonly lastStateByConversationId = new Map<string, ConversationViewState>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly commsMonitor: CommsMonitor,
    private readonly liveMonitor: LiveSessionMonitor,
  ) {
    this.disposables.push(
      commsMonitor.onDidChange(() => this.panelsByConversationId.forEach((_panel, conversationId) => this.postState(conversationId))),
      vscode.commands.registerCommand(OPEN_CONVERSATION_COMMAND, (conversationId: unknown) => {
        if (typeof conversationId === "string") {
          this.show(conversationId);
        }
      }),
    );
  }

  show(conversationId: string): void {
    const existingPanel = this.panelsByConversationId.get(conversationId);
    if (existingPanel !== undefined) {
      existingPanel.reveal(undefined, false);
      return;
    }
    const state = conversationViewState(this.commsMonitor.model, conversationId);
    if (state === undefined) {
      void vscode.window.showInformationMessage("Overseer: that conversation is no longer active.");
      return;
    }
    this.panelsByConversationId.set(conversationId, this.createPanel(conversationId, state.title));
    this.postState(conversationId);
  }

  private createPanel(conversationId: string, title: string): vscode.WebviewPanel {
    const mediaRoot = vscode.Uri.joinPath(this.extensionUri, "media");
    const panel = vscode.window.createWebviewPanel(
      CONVERSATION_VIEW_TYPE,
      title,
      { viewColumn: activeEditorColumn(), preserveFocus: false },
      { enableScripts: true, localResourceRoots: [mediaRoot] },
    );
    const codiconStylesheet = panel.webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "codicons", "codicon.css"));
    const comicCss = comicConversationCss(panel.webview.asWebviewUri(mediaRoot).toString());
    panel.webview.html = conversationHtml(crypto.randomBytes(16).toString("base64"), panel.webview.cspSource, codiconStylesheet.toString(), comicCss);
    const panelDisposables: vscode.Disposable[] = [
      panel.webview.onDidReceiveMessage((message: ConversationMessage) => void this.receive(conversationId, message)),
      panel.onDidChangeViewState(() => this.postState(conversationId)),
    ];
    panel.onDidDispose(() => {
      panelDisposables.forEach((disposable) => disposable.dispose());
      this.panelsByConversationId.delete(conversationId);
      this.lastStateByConversationId.delete(conversationId);
    });
    return panel;
  }

  // A conversation that leaves the model keeps showing its last state rather than going blank.
  private postState(conversationId: string): void {
    const panel = this.panelsByConversationId.get(conversationId);
    if (panel === undefined) {
      return;
    }
    const state = conversationViewState(this.commsMonitor.model, conversationId) ?? this.lastStateByConversationId.get(conversationId);
    if (state === undefined) {
      return;
    }
    this.lastStateByConversationId.set(conversationId, state);
    panel.title = state.title;
    void panel.webview.postMessage({ type: "state", state });
  }

  private async receive(conversationId: string, message: ConversationMessage): Promise<void> {
    const threadId = this.lastStateByConversationId.get(conversationId)?.threadId;
    switch (message.type) {
      case "ready":
        this.postState(conversationId);
        return;
      case "openLog":
        if (threadId !== undefined) {
          await openThreadLog(this.commsMonitor.model, threadId);
        }
        return;
      case "stop":
        if (threadId !== undefined) {
          await stopThread({ model: () => this.commsMonitor.model, liveSession: (sessionId) => this.liveMonitor.get(sessionId) }, threadId);
        }
        return;
    }
  }

  dispose(): void {
    this.panelsByConversationId.forEach((panel) => panel.dispose());
    this.disposables.forEach((disposable) => disposable.dispose());
  }
}

function conversationHtml(nonce: string, cspSource: string, codiconStylesheet: string, comicCss: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data:; font-src ${cspSource}; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Conversation</title>
<link rel="stylesheet" href="${codiconStylesheet}">
<style nonce="${nonce}">
${CONNECT_SHARED_CSS}
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family);
    font-size: 13px;
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
  }
  .page { max-width: 760px; }
  .conv-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s3); padding: var(--s3) var(--s4); border-bottom: 1px solid var(--hairline); }
  .cable { display: flex; align-items: center; gap: var(--s2); font: 600 13px var(--mono); min-width: 0; }
  .cable .wire { position: relative; width: 64px; height: 2px; background: color-mix(in srgb, var(--c) 45%, transparent); overflow: hidden; flex-shrink: 0; }
  .cable .wire i { position: absolute; top: -1px; left: -12px; width: 12px; height: 4px; border-radius: 2px; background: var(--c); animation: travel 1.8s ease-in-out infinite; }
  .btn { height: 24px; padding: 0 10px; border: 1px solid var(--hairline); border-radius: 2px; font-size: 12px; }
  .btn:hover { background: var(--vscode-list-hoverBackground); }
  .btn.danger { color: var(--vscode-charts-red); border-color: color-mix(in srgb, var(--vscode-charts-red) 40%, transparent); }
  .brief { margin: var(--s3) var(--s4) 0; padding: var(--s2) var(--s3); border: 1px solid var(--hairline); border-radius: 2px; display: grid; grid-template-columns: auto 1fr; gap: 2px var(--s3); font-size: 12px; }
  .brief dt { font: 11px var(--mono); color: var(--muted); }
  .brief dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
  .chat { display: flex; flex-direction: column; gap: var(--s3); padding: var(--s4); }
  .msg { display: flex; flex-direction: column; gap: 4px; max-width: 82%; min-width: 0; }
  .msg.right { align-self: flex-end; align-items: flex-end; }
  .env { display: flex; align-items: center; gap: var(--s2); font: 11px var(--mono); color: var(--muted); }
  .bubble { padding: var(--s2) var(--s3); border: 1px solid var(--hairline); border-radius: 2px 8px 8px 8px; background: var(--vscode-sideBar-background); font-size: 13px; overflow-wrap: anywhere; white-space: pre-wrap; }
  .msg.right .bubble { border-radius: 8px 2px 8px 8px; border-color: color-mix(in srgb, var(--vscode-charts-blue) 35%, transparent); background: color-mix(in srgb, var(--vscode-charts-blue) 8%, var(--vscode-editor-background)); }
  .bubble .prog { display: block; margin-bottom: 4px; font: 11.5px var(--mono); color: var(--muted); white-space: normal; }
  .marker { align-self: center; display: flex; align-items: center; gap: var(--s2); font: 11px var(--mono); color: var(--muted); }
  .marker::before, .marker::after { content: ""; width: 40px; height: 1px; background: var(--hairline); }
  .composer { margin: 0 var(--s4) var(--s4); padding: var(--s2) var(--s3); border: 1px dashed var(--hairline); font-size: 12px; color: var(--muted); }
${comicCss}
</style>
</head>
<body>
<div class="page">
  <div class="conv-head" id="head"></div>
  <div id="brief"></div>
  <div class="chat" id="chat"></div>
  <div class="composer">Messages arrive live. Overseer only watches; the sessions do the talking.</div>
</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const NEAR_BOTTOM_PX = 48;
${CONNECT_SHARED_SCRIPT}

  function button(label, className, onClick) {
    const created = element("button", className, label);
    created.addEventListener("click", onClick);
    return created;
  }

  function renderHead(state) {
    const head = document.getElementById("head");
    head.className = "conv-head " + toneClass(state.tone);
    const wire = element("span", "wire");
    wire.append(element("i"));
    const cable = element("div", "cable");
    cable.append(element("span", undefined, state.requesterName), wire, element("span", undefined, state.peerName));
    head.replaceChildren(cable, chip(state.tone, state.stateLabel), element("span", "meta", state.metaText), element("span", "spacer"));
    if (state.threadId) {
      head.append(button("Open log", "btn", () => vscode.postMessage({ type: "openLog" })));
    }
    if (state.canStop) {
      head.append(button("Stop thread", "btn danger", () => vscode.postMessage({ type: "stop" })));
    }
  }

  function renderBrief(brief) {
    const container = document.getElementById("brief");
    container.replaceChildren();
    if (!brief) {
      return;
    }
    const list = element("dl", "brief");
    const fields = [["goal", brief.goal], ["writer", brief.writer], ["done when", brief.doneWhen]];
    fields.filter(([, value]) => value).forEach(([label, value]) => list.append(element("dt", undefined, label), element("dd", undefined, value)));
    container.append(list);
  }

  // The requester's envelope reads left to right toward its bubble; the peer's mirrors it.
  function messageEntry(entry) {
    const message = element("div", "msg" + (entry.side === "right" ? " right" : ""));
    const envelope = element("div", "env");
    const stateChip = chip(entry.tone, entry.stateLabel);
    if (entry.side === "right") {
      envelope.append(element("span", undefined, "msg " + entry.number + " · " + entry.senderName + " · " + entry.timeLabel), stateChip);
    } else {
      envelope.append(stateChip, element("span", undefined, entry.timeLabel + " · " + entry.senderName + " · msg " + entry.number));
    }
    const bubble = element("div", "bubble");
    if (entry.progress) {
      bubble.append(element("span", "prog", "progress: " + entry.progress));
    }
    if (entry.body) {
      bubble.append(document.createTextNode(entry.body));
    }
    message.append(envelope, bubble);
    return message;
  }

  function renderChat(entries) {
    const chat = document.getElementById("chat");
    const scroller = document.scrollingElement;
    const isNearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
    chat.replaceChildren(...entries.map((entry) => (entry.kind === "marker" ? element("div", "marker", entry.text) : messageEntry(entry))));
    if (isNearBottom) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }

  window.addEventListener("message", (event) => {
    if (event.data && event.data.type === "state") {
      const state = event.data.state;
      renderHead(state);
      renderBrief(state.brief);
      renderChat(state.entries);
    }
  });
  vscode.postMessage({ type: "ready" });
</script>
</body>
</html>`;
}
