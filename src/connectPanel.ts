import * as crypto from "crypto";
import * as vscode from "vscode";
import { commsHookPaths, hasCommsHook } from "./commsHooks";
import { CommsMonitor } from "./commsMonitor";
import { comicConnectCss } from "./comicWebviewStyles";
import { CONNECT_SHARED_CSS, CONNECT_SHARED_SCRIPT } from "./connectWebviewStyles";
import { OPEN_CONVERSATION_COMMAND, openThreadLog, stopThread } from "./connectActions";
import { connectViewState } from "./connectView";
import { readSettings } from "./hookInstall";
import { LiveSessionMonitor } from "./liveSessions";
import { findSessionTerminal } from "./terminals";

export const CONNECT_PANEL_VIEW_ID = "overseer.connect";
// Thread ages are relative, so the view reposts now and then while it is visible.
const AGE_REFRESH_MS = 30_000;
// The hook rarely changes outside the install and remove commands, so settings.json is read again only this often.
const HOOK_STATE_REFRESH_MS = 5 * 60_000;

type PanelMessage =
  | { type: "ready" }
  | { type: "openConversation"; conversationId: unknown }
  | { type: "openLog"; threadId: unknown }
  | { type: "stop"; threadId: unknown }
  | { type: "installHook" };

export class ConnectPanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private viewDisposables: vscode.Disposable[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private ageTimer: ReturnType<typeof setInterval> | undefined;
  private hookStateTimer: ReturnType<typeof setInterval> | undefined;
  private isHookInstalled: boolean;
  private lastPostedStateSignature: string | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly claudeHome: string,
    private readonly commsMonitor: CommsMonitor,
    private readonly liveMonitor: LiveSessionMonitor,
    private readonly overseerTitle: (sessionId: string) => string | undefined,
  ) {
    this.isHookInstalled = this.readIsHookInstalled();
    this.disposables.push(
      commsMonitor.onDidChange(() => this.postState()),
      liveMonitor.onDidChange(() => this.postState()),
    );
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.disposeView();
    this.view = webviewView;
    this.lastPostedStateSignature = undefined;
    const mediaRoot = vscode.Uri.joinPath(this.extensionUri, "media");
    webviewView.webview.options = { enableScripts: true, localResourceRoots: [mediaRoot] };
    const codiconStylesheet = webviewView.webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "codicons", "codicon.css"));
    const comicCss = comicConnectCss(webviewView.webview.asWebviewUri(mediaRoot).toString());
    webviewView.webview.html = panelHtml(crypto.randomBytes(16).toString("base64"), webviewView.webview.cspSource, codiconStylesheet.toString(), comicCss);
    this.viewDisposables.push(
      webviewView.webview.onDidReceiveMessage((message: PanelMessage) => void this.receive(message)),
      webviewView.onDidChangeVisibility(() => this.syncVisibility()),
      webviewView.onDidDispose(() => this.disposeView()),
    );
    this.syncVisibility();
  }

  dispose(): void {
    this.disposeView();
    this.disposables.forEach((disposable) => disposable.dispose());
  }

  refreshHookInstalled(): void {
    this.isHookInstalled = this.readIsHookInstalled();
    this.postState();
  }

  private syncVisibility(): void {
    if (this.view?.visible !== true) {
      this.stopTimers();
      return;
    }
    this.ageTimer ??= setInterval(() => this.postState(), AGE_REFRESH_MS);
    this.hookStateTimer ??= setInterval(() => this.refreshHookInstalled(), HOOK_STATE_REFRESH_MS);
    this.postState();
  }

  private stopTimers(): void {
    clearInterval(this.ageTimer);
    this.ageTimer = undefined;
    clearInterval(this.hookStateTimer);
    this.hookStateTimer = undefined;
  }

  private readIsHookInstalled(): boolean {
    const settings = readSettings(commsHookPaths(this.claudeHome).settingsFile);
    return settings !== undefined && hasCommsHook(settings);
  }

  private postState(): void {
    if (this.view?.visible !== true) {
      return;
    }
    const state = connectViewState({
      model: this.commsMonitor.model,
      liveSessions: this.liveMonitor.all(),
      hasTerminalHere: (sessionId) => findSessionTerminal(sessionId) !== undefined,
      overseerTitle: this.overseerTitle,
      isHookInstalled: this.isHookInstalled,
      nowMs: Date.now(),
    });
    const stateSignature = JSON.stringify(state);
    if (stateSignature === this.lastPostedStateSignature) {
      return;
    }
    this.lastPostedStateSignature = stateSignature;
    this.view.description = state.activeConversationCount > 0 ? `${state.activeConversationCount} live` : undefined;
    void this.view.webview.postMessage({ type: "state", state });
  }

  private async receive(message: PanelMessage): Promise<void> {
    switch (message.type) {
      case "ready":
        this.lastPostedStateSignature = undefined;
        this.postState();
        return;
      case "openConversation":
        if (typeof message.conversationId === "string") {
          await vscode.commands.executeCommand(OPEN_CONVERSATION_COMMAND, message.conversationId);
        }
        return;
      case "openLog":
        if (typeof message.threadId === "string") {
          await openThreadLog(this.commsMonitor.model, message.threadId);
        }
        return;
      case "stop":
        if (typeof message.threadId === "string") {
          await stopThread(
            { model: () => this.commsMonitor.model, liveSession: (sessionId) => this.liveMonitor.get(sessionId) },
            message.threadId,
          );
        }
        return;
      case "installHook":
        await vscode.commands.executeCommand("overseer.installCommsHook");
        return;
    }
  }

  private disposeView(): void {
    this.stopTimers();
    this.viewDisposables.forEach((disposable) => disposable.dispose());
    this.viewDisposables = [];
    this.view = undefined;
  }
}

function panelHtml(nonce: string, cspSource: string, codiconStylesheet: string, comicCss: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data:; font-src ${cspSource}; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Connect</title>
<link rel="stylesheet" href="${codiconStylesheet}">
<style nonce="${nonce}">
${CONNECT_SHARED_CSS}
  html, body { overflow-x: hidden; }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family);
    font-size: 13px;
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
  }
  .board { position: relative; height: 200px; margin-bottom: var(--s3); }
  .board[hidden] { display: none; }
  .board svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .edge { fill: none; stroke-width: 1.5; stroke: var(--c); opacity: .5; animation: breathe 2.4s ease-in-out infinite; }
  .edge.s-blocked { stroke-dasharray: 4 3; opacity: .9; animation: march .8s linear infinite; }
  .edge.s-done { opacity: .25; animation: none; }
  .edge.s-message { stroke-dasharray: 1 3; }
  .packet { fill: var(--c); }
  .trail { stroke: var(--c); stroke-width: 3; stroke-linecap: round; fill: none; opacity: .35; }
  .node { position: absolute; transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; gap: var(--s1); width: 84px; }
  .node.claude { --k: var(--vscode-charts-orange); }
  .node.codex { --k: var(--vscode-charts-purple); }
  .node.antigravity { --k: var(--vscode-charts-green); }
  .jack { width: 14px; height: 14px; border-radius: 50%; box-sizing: border-box; border: 1.5px solid var(--k); background: var(--vscode-sideBar-background); display: grid; place-items: center; }
  .jack i { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); }
  .node.codex .jack { border-radius: 3px; }
  .node.codex .jack i { border-radius: 1px; }
  /* Scale the rotated square and its dot together so the diagonal still spans 14px. */
  .node.antigravity .jack { border-radius: 0; transform: rotate(45deg) scale(cos(45deg)); }
  .node.antigravity .jack i { border-radius: 0; }
  .node.busy .jack { border-color: var(--vscode-charts-blue); }
  .node.busy .jack i { background: var(--vscode-charts-blue); }
  .node.linked .jack { box-shadow: 0 0 0 3px color-mix(in srgb, var(--vscode-charts-blue) 22%, transparent); }
  .node .nm { font: 500 10.5px/13px var(--mono); max-width: 84px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center; }
  .node.idle .nm { color: var(--muted); }
  .node .tag {
    position: absolute; top: 100%; margin-top: var(--s1);
    height: 14px; box-sizing: border-box; padding: 0 var(--s1); border-radius: 2px;
    font: 9.5px/12px var(--mono); max-width: 84px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    color: var(--vscode-foreground);
    border: 1px solid color-mix(in srgb, var(--k) 45%, transparent);
    background: color-mix(in srgb, var(--k) 14%, transparent);
  }
  .warn { position: absolute; transform: translate(-50%, -50%); font: 700 10px var(--mono); color: var(--vscode-charts-yellow); background: var(--vscode-sideBar-background); border: 1px solid color-mix(in srgb, var(--vscode-charts-yellow) 45%, transparent); border-radius: 8px; padding: 0 5px; line-height: 14px; }
  .section-header { display: flex; align-items: center; gap: var(--s1); height: 26px; padding: 0 var(--s2) 0 var(--s4); border-top: 1px solid var(--hairline); font: 700 11px var(--vscode-font-family); text-transform: uppercase; letter-spacing: .06em; }
  .section-header .name { flex: 1; }
  .count { min-width: 18px; height: 16px; padding: 0 4px; box-sizing: border-box; border-radius: 8px; font: 10px/16px var(--mono); text-align: center; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .row { display: flex; flex-direction: column; gap: 3px; padding: var(--s2) var(--s3) var(--s2) var(--s4); border-bottom: 1px solid var(--hairline); cursor: pointer; }
  .row:hover { background: var(--vscode-list-hoverBackground); }
  .row-top { display: flex; align-items: center; gap: var(--s2); min-width: 0; }
  .pair { display: flex; align-items: center; gap: 4px; min-width: 0; font: 500 11px var(--mono); white-space: nowrap; overflow: hidden; }
  .pair span { overflow: hidden; text-overflow: ellipsis; }
  .pair .arrow { color: var(--muted); flex-shrink: 0; }
  .progress { font-size: 12.5px; line-height: 17px; color: var(--vscode-foreground); overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
  .actions { display: flex; gap: var(--s3); }
  .feed .row { flex-direction: row; align-items: baseline; gap: var(--s2); cursor: default; padding-block: 5px; }
  .feed .t { font: 11px var(--mono); color: var(--muted); flex-shrink: 0; }
  .feed .what { min-width: 0; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .feed .what b { font: 500 11px var(--mono); }
  .feed .what .chip { display: inline-block; vertical-align: middle; }
  .feed .row.fresh { animation: flash 1.6s ease-out; }
  .feed .row.note { font-size: 11.5px; font-style: italic; color: var(--muted); }
  .row.stale { opacity: .55; }
  .chip.stale { border-style: dashed; }
  .empty { display: flex; flex-direction: column; gap: var(--s2); padding: var(--s3) var(--s4) var(--s4); border-top: 1px solid var(--hairline); }
  .empty.no-sessions { color: var(--muted); padding-block: var(--s2); border-top: none; }
  .empty .headline { display: flex; align-items: center; gap: var(--s2); font: 500 12px var(--mono); }
  .empty .headline .codicon { color: var(--muted); }
  .empty p { margin: 0; font-size: 12px; color: var(--muted); }
  .empty .link { align-self: flex-start; }
${comicCss}
</style>
</head>
<body>
<div class="board" id="board" hidden><svg id="wires" aria-hidden="true"></svg></div>
<div id="sections"></div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
  const EDGE_BEND = 0.35;
  const PACKET_DURATION_MS = 900;
  const PACKET_TRAIL_LENGTH = 12;
  const MAX_PACKETS_PER_UPDATE = 3;
  const BOARD_PADDING = 4;
  const MODE_TAG_TITLE = "Different permission modes: messages may be held for approval in the receiving session";
${CONNECT_SHARED_SCRIPT}
  const board = document.getElementById("board");
  const wires = document.getElementById("wires");
  // Feed keys already seen, so only messages that arrive after the view opens animate.
  const savedState = vscode.getState();
  let seenFeedKeys = new Set(savedState && Array.isArray(savedState.seenFeedKeys) ? savedState.seenFeedKeys : []);
  let hasSeenFeed = savedState !== undefined && Array.isArray(savedState.seenFeedKeys);
  let viewState = undefined;
  let nodePositions = {};
  let nodeElements = {};
  let edgePaths = {};
  let boardCenter = { x: 0, y: 0 };
  let boardLayoutKey = "";

  // Positions depend only on the node order and the board size; when both hold, the board updates in place so packets keep flying.
  function syncBoard() {
    const nodes = viewState ? viewState.nodes : [];
    if (layoutKeyOf(nodes) !== boardLayoutKey) {
      layoutBoard();
      return;
    }
    nodes.forEach(updateNode);
    const edgeIds = new Set(viewState.edges.map((edge) => edge.conversationId));
    Object.keys(edgePaths).filter((conversationId) => !edgeIds.has(conversationId)).forEach(removeEdge);
    viewState.edges.forEach((edge) => {
      const existing = edgePaths[edge.conversationId];
      if (existing === undefined || existing.signature !== JSON.stringify(edge)) {
        removeEdge(edge.conversationId);
        drawEdge(edge);
      }
    });
  }

  // A node sits centered on its point and its AI tag hangs below it, so the ring needs more room below than above.
  function nodeFootprint() {
    const probe = element("div", "node");
    probe.style.visibility = "hidden";
    const nameProbe = element("span", "nm");
    nameProbe.textContent = "M";
    const tagProbe = element("span", "tag");
    tagProbe.textContent = "M";
    probe.append(element("span", "jack"), nameProbe, tagProbe);
    board.append(probe);
    const above = probe.offsetHeight / 2;
    const below = tagProbe.offsetTop + tagProbe.offsetHeight - above;
    probe.remove();
    return { above, below };
  }

  function layoutKeyOf(nodes) {
    return JSON.stringify([nodes.map((node) => node.key), board.clientWidth, board.clientHeight]);
  }

  function layoutBoard() {
    board.querySelectorAll(".node, .warn").forEach((node) => node.remove());
    wires.replaceChildren();
    nodePositions = {};
    nodeElements = {};
    edgePaths = {};
    const nodes = viewState ? viewState.nodes : [];
    board.hidden = nodes.length === 0;
    boardLayoutKey = layoutKeyOf(nodes);
    if (nodes.length === 0) {
      return;
    }
    const width = board.clientWidth;
    const height = board.clientHeight;
    const footprint = nodeFootprint();
    const radiusX = Math.max(0, width / 2 - 48);
    const radiusY = Math.max(0, (height - footprint.above - footprint.below - 2 * BOARD_PADDING) / 2);
    boardCenter = { x: width / 2, y: BOARD_PADDING + footprint.above + radiusY };
    nodes.forEach((node, index) => {
      const angle = -Math.PI / 2 + (index * 2 * Math.PI) / nodes.length;
      nodePositions[node.key] = { x: boardCenter.x + radiusX * Math.cos(angle), y: boardCenter.y + radiusY * Math.sin(angle) };
    });
    viewState.edges.forEach(drawEdge);
    nodes.forEach((node) => {
      const nodeElement = element("div", "node");
      nodeElement.style.left = nodePositions[node.key].x + "px";
      nodeElement.style.top = nodePositions[node.key].y + "px";
      const jack = element("span", "jack");
      jack.append(element("i"));
      nodeElement.append(jack, element("span", "nm"), element("span", "tag"));
      board.append(nodeElement);
      nodeElements[node.key] = nodeElement;
      updateNode(node);
    });
  }

  function updateNode(node) {
    const nodeElement = nodeElements[node.key];
    const status = node.isBusy ? "busy" : "idle";
    nodeElement.className = "node " + node.agentKind + " " + status + (node.isLinked ? " linked" : "");
    nodeElement.title = [node.name, node.aiName, node.model, status].filter(Boolean).join(" · ");
    nodeElement.querySelector(".nm").textContent = node.name;
    nodeElement.querySelector(".tag").textContent = node.aiName;
  }

  // New wires go under any packet in flight.
  function drawEdge(edge) {
    const from = nodePositions[edge.fromKey];
    const to = nodePositions[edge.toKey];
    const midX = (from.x + to.x) / 2;
    const midY = (from.y + to.y) / 2;
    const controlX = midX + (boardCenter.x - midX) * EDGE_BEND;
    const controlY = midY + (boardCenter.y - midY) * EDGE_BEND;
    const path = document.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", "M" + from.x + "," + from.y + " Q" + controlX + "," + controlY + " " + to.x + "," + to.y);
    path.setAttribute("class", "edge " + toneClass(edge.tone));
    wires.insertBefore(path, wires.querySelector("g"));
    let tag = undefined;
    if (edge.isModeMismatch) {
      tag = element("span", "warn", "mode");
      tag.title = MODE_TAG_TITLE;
      tag.style.left = 0.25 * from.x + 0.5 * controlX + 0.25 * to.x + "px";
      tag.style.top = 0.25 * from.y + 0.5 * controlY + 0.25 * to.y + "px";
      board.append(tag);
    }
    edgePaths[edge.conversationId] = { path, tag, fromKey: edge.fromKey, tone: edge.tone, signature: JSON.stringify(edge) };
  }

  function removeEdge(conversationId) {
    const edge = edgePaths[conversationId];
    if (edge === undefined) {
      return;
    }
    edge.path.remove();
    if (edge.tag) {
      edge.tag.remove();
    }
    delete edgePaths[conversationId];
  }

  function firePacket(feedRow) {
    const edge = edgePaths[feedRow.conversationId];
    if (edge === undefined || prefersReducedMotion()) {
      return;
    }
    const isReverse = edge.fromKey !== feedRow.fromKey;
    const pathLength = edge.path.getTotalLength();
    const group = document.createElementNS(SVG_NAMESPACE, "g");
    group.setAttribute("class", toneClass(edge.tone));
    const trail = document.createElementNS(SVG_NAMESPACE, "path");
    trail.setAttribute("class", "trail");
    trail.setAttribute("d", edge.path.getAttribute("d"));
    trail.setAttribute("stroke-dasharray", PACKET_TRAIL_LENGTH + " " + pathLength);
    const packet = document.createElementNS(SVG_NAMESPACE, "circle");
    packet.setAttribute("r", "3");
    packet.setAttribute("class", "packet");
    group.append(trail, packet);
    wires.append(group);
    const startedAt = performance.now();
    const step = (now) => {
      const linear = Math.min(1, (now - startedAt) / PACKET_DURATION_MS);
      const eased = linear < 0.5 ? 2 * linear * linear : 1 - Math.pow(-2 * linear + 2, 2) / 2;
      const distance = isReverse ? pathLength * (1 - eased) : pathLength * eased;
      const point = edge.path.getPointAtLength(distance);
      packet.setAttribute("cx", point.x);
      packet.setAttribute("cy", point.y);
      trail.setAttribute("stroke-dashoffset", isReverse ? -distance : PACKET_TRAIL_LENGTH - distance);
      if (linear < 1) {
        requestAnimationFrame(step);
      } else {
        setTimeout(() => group.remove(), 150);
      }
    };
    requestAnimationFrame(step);
  }

  function sectionHeader(name, count) {
    const header = element("div", "section-header");
    header.append(element("span", "name", name), element("span", "count", String(count)));
    return header;
  }

  function pairLine(fromName, toName) {
    const pair = element("div", "pair");
    pair.append(element("span", undefined, fromName), element("span", "arrow", "→"), element("span", undefined, toName));
    return pair;
  }

  function actionButton(label, className, onClick) {
    const button = element("button", className, label);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function openConversation(conversationId) {
    if (conversationId) {
      vscode.postMessage({ type: "openConversation", conversationId });
    }
  }

  function threadRow(thread) {
    const row = element("div", "row");
    row.tabIndex = 0;
    row.addEventListener("click", () => openConversation(thread.conversationId));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        openConversation(thread.conversationId);
      }
    });
    const top = element("div", "row-top");
    const stateChip = thread.isStale ? element("span", "chip stale", "stale") : chip(thread.tone, thread.stateLabel);
    if (thread.isStale) {
      row.classList.add("stale");
      stateChip.title = "No activity for a day. Last state: " + thread.stateLabel;
    }
    top.append(element("span", "pair", thread.id), element("span", "spacer"), stateChip, element("span", "meta", thread.metaText));
    row.append(top, pairLine(thread.fromName, thread.toName));
    if (thread.progress) {
      row.append(element("div", "progress", thread.progress));
    }
    const actions = element("div", "actions");
    if (thread.conversationId) {
      actions.append(actionButton("Open", "link", () => openConversation(thread.conversationId)));
    }
    actions.append(actionButton("Log", "link", () => vscode.postMessage({ type: "openLog", threadId: thread.id })));
    if (thread.isOpen) {
      actions.append(actionButton("Stop", "link stop", () => vscode.postMessage({ type: "stop", threadId: thread.id })));
    }
    row.append(actions);
    return row;
  }

  function feedRow(item, isFresh) {
    const row = element("div", "row" + (isFresh ? " fresh" : ""));
    const what = element("span", "what");
    what.append(element("b", undefined, item.fromName), document.createTextNode(" → "), element("b", undefined, item.toName), document.createTextNode(" "));
    if (item.chip) {
      what.append(chip(item.chip.tone, item.chip.label), document.createTextNode(" "));
    }
    what.append(document.createTextNode(item.text));
    what.title = item.text;
    row.append(element("span", "t", item.timeLabel), what);
    return row;
  }

  function emptyBlock() {
    const block = element("div", "empty");
    const headline = element("div", "headline");
    block.append(headline);
    if (viewState.nodes.length === 0) {
      block.classList.add("no-sessions");
      headline.append(element("span", "codicon codicon-circle-slash"), element("span", undefined, "No live sessions"));
    } else {
      headline.append(element("span", "codicon codicon-plug"), element("span", undefined, "No conversations yet"));
      block.append(element("p", undefined, "Conversations appear here when sessions message each other."));
    }
    if (viewState.showsInstallHook) {
      block.append(actionButton("Install Connect Hook", "link", () => vscode.postMessage({ type: "installHook" })));
    }
    return block;
  }

  function render(freshKeys) {
    const sections = document.getElementById("sections");
    sections.replaceChildren();
    syncBoard();
    if (viewState.nodes.length === 0 || viewState.isEmpty) {
      sections.append(emptyBlock());
    }
    if (viewState.isEmpty) {
      return;
    }
    sections.append(sectionHeader("Threads", viewState.threads.length));
    const threadList = element("div");
    viewState.threads.forEach((thread) => threadList.append(threadRow(thread)));
    sections.append(threadList);
    sections.append(sectionHeader("Feed", viewState.feed.length));
    const feedList = element("div", "feed");
    if (viewState.unreadableSendNote) {
      const noteRow = element("div", "row note", viewState.unreadableSendNote);
      noteRow.title = "These SendMessage calls were too large for the Connect hook to record whole.";
      feedList.append(noteRow);
    }
    viewState.feed.forEach((item) => feedList.append(feedRow(item, freshKeys.has(item.key))));
    sections.append(feedList);
  }

  // The newest messages arrive first in the feed; packets fire oldest first so they land in order.
  function receiveState(state) {
    viewState = state;
    const freshRows = hasSeenFeed ? state.feed.filter((item) => !seenFeedKeys.has(item.key)) : [];
    seenFeedKeys = new Set(state.feed.map((item) => item.key));
    hasSeenFeed = true;
    vscode.setState({ seenFeedKeys: [...seenFeedKeys] });
    render(new Set(freshRows.map((item) => item.key)));
    freshRows.slice(0, MAX_PACKETS_PER_UPDATE).reverse().forEach(firePacket);
  }

  window.addEventListener("message", (event) => {
    if (event.data && event.data.type === "state") {
      receiveState(event.data.state);
    }
  });
  new ResizeObserver(() => {
    if (viewState !== undefined) {
      layoutBoard();
    }
  }).observe(board);
  vscode.postMessage({ type: "ready" });
</script>
</body>
</html>`;
}
