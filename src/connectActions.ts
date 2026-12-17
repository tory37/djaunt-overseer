import * as path from "path";
import * as vscode from "vscode";
import { CommsModel } from "./commsModel";
import { STOP_SLASH_COMMAND, stopCheck, threadRequester } from "./connectView";
import { LiveSession } from "./liveParse";
import { findSessionTerminal, sendSlashCommand } from "./terminals";

const LOG_FILE_NAME = "log.md";
export const OPEN_CONVERSATION_COMMAND = "overseer.openConversation";
export const CONNECT_VIEW_FOCUS_COMMAND = "overseer.connect.focus";

export interface ConnectActionSources {
  model: () => CommsModel;
  liveSession: (sessionId: string) => LiveSession | undefined;
}

export async function openThreadLog(model: CommsModel, threadId: string): Promise<void> {
  const thread = model.threads.find((candidate) => candidate.id === threadId);
  if (thread === undefined) {
    void vscode.window.showInformationMessage(`Overseer: thread ${threadId} is gone.`);
    return;
  }
  try {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(thread.dir, LOG_FILE_NAME)));
    await vscode.window.showTextDocument(document, { preview: true });
  } catch (error) {
    void vscode.window.showWarningMessage(`Overseer: can't open the log for ${threadId}: ${String(error)}`);
  }
}

// Stop types into the requester's own terminal, and only while it is idle, because input typed while Claude works is lost.
export async function stopThread(sources: ConnectActionSources, threadId: string): Promise<void> {
  const model = sources.model();
  const thread = model.threads.find((candidate) => candidate.id === threadId);
  if (thread === undefined) {
    void vscode.window.showInformationMessage(`Overseer: thread ${threadId} is gone.`);
    return;
  }
  const requester = threadRequester(thread, model.conversations);
  const requesterName = requester?.name ?? thread.messages[0]?.from ?? "The requester";
  const sessionId = requester?.sessionId;
  const terminal = sessionId === undefined ? undefined : findSessionTerminal(sessionId);
  const check = stopCheck(sessionId === undefined ? undefined : sources.liveSession(sessionId), terminal !== undefined, requesterName);
  if (!check.canStop || terminal === undefined) {
    void vscode.window.showInformationMessage(`Overseer: can't stop ${threadId}. ${check.canStop ? "" : check.reason}`.trim());
    return;
  }
  await sendSlashCommand(terminal, STOP_SLASH_COMMAND);
  void vscode.window.showInformationMessage(`Overseer: sent ${STOP_SLASH_COMMAND} to ${requesterName} for ${threadId}.`);
}
