import * as vscode from "vscode";
import { BackgroundWorkMonitor } from "./backgroundWorkMonitor";
import { CommsMonitor } from "./commsMonitor";
import { LiveSessionMonitor } from "./liveSessions";
import { Registry } from "./registry";
import { sessionActivityDecoration } from "./sessionActivityDecoration";
import { MarkedStatus, parseSessionStatuses, SessionStatus, sessionLabelColorId, StatusOption, statusOfSession } from "./sessionStatuses";
import { findSessionTerminal } from "./terminals";

const SESSION_STATUS_SCHEME = "overseer-session";
const STATUSES_SETTING = "sessionStatuses";

export function configuredStatuses(): SessionStatus[] {
  return parseSessionStatuses(vscode.workspace.getConfiguration("overseer").get<unknown>(STATUSES_SETTING));
}

export function configuredStatusOptions(): StatusOption[] {
  return configuredStatuses().map(({ id, name, asksReason, done }) => ({ id, name, asksReason, done }));
}

export async function saveStatuses(statuses: SessionStatus[]): Promise<void> {
  await vscode.workspace.getConfiguration("overseer").update(STATUSES_SETTING, statuses, vscode.ConfigurationTarget.Global);
}

export function sessionStatusFor(registry: Registry, sessionId: string): MarkedStatus | undefined {
  const status = statusOfSession(sessionId, registry.sessionStatusIds(), configuredStatuses());
  return status && { ...status, reason: registry.sessionStatusReasons()[sessionId] };
}

// A status the user set wins; otherwise the analyzer's derived status shows, tagged as automatic.
export function shownSessionStatus(registry: Registry, sessionId: string, derivedStatusId: string | undefined): { status: MarkedStatus; isDerived: boolean } | undefined {
  const userStatus = sessionStatusFor(registry, sessionId);
  if (userStatus !== undefined) {
    return { status: userStatus, isDerived: false };
  }
  const derivedStatus = derivedStatusId === undefined ? undefined : configuredStatuses().find((status) => status.id === derivedStatusId);
  return derivedStatus === undefined ? undefined : { status: derivedStatus, isDerived: true };
}

// Tree rows carry this URI so the decoration below can tint the label and add the badge.
export function sessionStatusUri(sessionId: string): vscode.Uri {
  return vscode.Uri.from({ scheme: SESSION_STATUS_SCHEME, path: `/${sessionId}` });
}

export class SessionStatusDecorations implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly decorationChangeEmitter = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this.decorationChangeEmitter.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly registry: Registry,
    private readonly liveMonitor: LiveSessionMonitor,
    private readonly backgroundWork: BackgroundWorkMonitor,
    private readonly commsMonitor: CommsMonitor,
  ) {
    this.subscriptions = [
      commsMonitor.onDidChange(() => this.refresh()),
      registry.onDidChange(() => this.refresh()),
      liveMonitor.onDidChange(() => this.refresh()),
      backgroundWork.onDidChange(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`overseer.${STATUSES_SETTING}`)) {
          this.refresh();
        }
      }),
    ];
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== SESSION_STATUS_SCHEME) {
      return undefined;
    }
    const sessionId = uri.path.slice(1);
    const status = sessionStatusFor(this.registry, sessionId);
    const liveSession = this.liveMonitor.get(sessionId);
    const hasOpenTerminal = findSessionTerminal(sessionId) !== undefined;
    const decoration = sessionActivityDecoration({
      isReady: this.registry.isReady(sessionId) && liveSession !== undefined,
      tasks: this.backgroundWork.tasksFor(sessionId),
      hasBackgroundShell: liveSession?.hasBackgroundShell ?? false,
      statusBadge: status?.badge,
      statusText: status === undefined ? undefined : status.reason ? `${status.name}: ${status.reason}` : status.name,
      statusColorId: sessionLabelColorId(status?.color, hasOpenTerminal, liveSession !== undefined),
      linkedPeerNames: this.commsMonitor.model.linksBySessionId.get(sessionId) ?? [],
      nowMs: Date.now(),
    });
    if (decoration === undefined) {
      return undefined;
    }
    const color = decoration.colorId === undefined ? undefined : new vscode.ThemeColor(decoration.colorId);
    return new vscode.FileDecoration(decoration.badge, decoration.tooltip, color);
  }

  // A cleared status needs its old row repainted too, so every pinned row refreshes, not only those with a status.
  refresh(): void {
    this.decorationChangeEmitter.fire(this.registry.pinnedSessionIds().map(sessionStatusUri));
  }

  // A terminal opened or closed changes only its own session's label color.
  refreshSession(sessionId: string): void {
    this.decorationChangeEmitter.fire([sessionStatusUri(sessionId)]);
  }

  dispose(): void {
    this.subscriptions.forEach((subscription) => subscription.dispose());
    this.decorationChangeEmitter.dispose();
  }
}

const CLEAR_STATUS_ID = "";

export async function pickSessionStatus(currentStatusIds: Set<string | undefined>): Promise<string | undefined | null> {
  const statuses = configuredStatuses();
  if (statuses.length === 0) {
    const choice = await vscode.window.showInformationMessage("Overseer: no statuses set up yet.", "Open Settings");
    if (choice !== undefined) {
      await vscode.commands.executeCommand("overseer.openStatusSettings");
    }
    return null;
  }
  const items = [
    ...statuses.map((status) => ({
      label: `$(${status.icon}) ${status.name}`,
      description: currentStatusIds.has(status.id) ? "current" : undefined,
      statusId: status.id,
    })),
    { label: "", kind: vscode.QuickPickItemKind.Separator, statusId: CLEAR_STATUS_ID },
    { label: "$(close) Clear Status", description: undefined, statusId: CLEAR_STATUS_ID },
  ];
  const picked = await vscode.window.showQuickPick(items, { placeHolder: "Set the session's status" });
  if (picked === undefined) {
    return null;
  }
  return picked.statusId === CLEAR_STATUS_ID ? undefined : picked.statusId;
}

// Returns the reason, "" for none, or undefined when the user cancels the whole change.
export async function askStatusReason(status: SessionStatus, currentReason: string | undefined): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: `Why is it ${status.name.toLowerCase()}?`,
    prompt: "Optional. It shows in the row's tooltip. Press Enter to skip.",
    value: currentReason,
  });
}
