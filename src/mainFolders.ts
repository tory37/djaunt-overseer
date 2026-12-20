import * as vscode from "vscode";

export const MAIN_FOLDERS_SETTING = "mobile.mainFolders";

// The folders that hold the user's projects, for the phone's New session.
export function readMainFolders(): string[] {
  const folders = vscode.workspace.getConfiguration("overseer").get<unknown>(MAIN_FOLDERS_SETTING);
  return Array.isArray(folders) ? folders.filter((folder): folder is string => typeof folder === "string" && folder !== "") : [];
}
