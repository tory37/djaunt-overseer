import * as vscode from "vscode";
import { CommsAlert } from "./commsModel";
import { CommsMonitor } from "./commsMonitor";
import { CONNECT_VIEW_FOCUS_COMMAND, OPEN_CONVERSATION_COMMAND, stopThread } from "./connectActions";
import { alertNotification, connectStatusBar, OPEN_CONVERSATION_ACTION, STOP_ACTION } from "./connectStatus";
import { LiveSessionMonitor } from "./liveSessions";

const WARNING_BACKGROUND_COLOR_ID = "statusBarItem.warningBackground";
const CONNECT_VIEW_SETTING = "overseer.views.connect";

function isConnectViewEnabled(): boolean {
  return vscode.workspace.getConfiguration().get<boolean>(CONNECT_VIEW_SETTING, true);
}

// The "$(link) n" status bar item for active conversations, and the notifications for comms alerts, both off with the Connect view.
export function registerConnectNotifications(commsMonitor: CommsMonitor, liveMonitor: LiveSessionMonitor): vscode.Disposable[] {
  const statusBarItem = vscode.window.createStatusBarItem("overseer.connect", vscode.StatusBarAlignment.Left, 99);
  statusBarItem.name = "Overseer Connect";
  statusBarItem.command = CONNECT_VIEW_FOCUS_COMMAND;
  const updateStatusBar = (): void => {
    const status = connectStatusBar(commsMonitor.model);
    if (!status.isVisible || !isConnectViewEnabled()) {
      statusBarItem.hide();
      return;
    }
    statusBarItem.text = status.text;
    statusBarItem.tooltip = status.tooltip;
    statusBarItem.backgroundColor = status.isWarning ? new vscode.ThemeColor(WARNING_BACKGROUND_COLOR_ID) : undefined;
    statusBarItem.show();
  };
  updateStatusBar();

  const showAlert = async (alert: CommsAlert): Promise<void> => {
    if (!isConnectViewEnabled()) {
      return;
    }
    const notification = alertNotification(alert);
    const show = notification.severity === "warning" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const choice = await show(notification.message, ...notification.actions);
    if (choice === OPEN_CONVERSATION_ACTION && alert.conversationId !== undefined) {
      await vscode.commands.executeCommand(OPEN_CONVERSATION_COMMAND, alert.conversationId);
    } else if (choice === STOP_ACTION && alert.threadId !== undefined) {
      await stopThread({ model: () => commsMonitor.model, liveSession: (sessionId) => liveMonitor.get(sessionId) }, alert.threadId);
    }
  };

  return [
    statusBarItem,
    commsMonitor.onDidChange(updateStatusBar),
    commsMonitor.onAlert((alert) => void showAlert(alert)),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration(CONNECT_VIEW_SETTING)) {
        updateStatusBar();
      }
    }),
  ];
}
