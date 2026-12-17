import * as fs from "fs";
import * as vscode from "vscode";
import { ClaudeSettings } from "./claudeHooks";
import { tildePath } from "./paths";

const INSTALL_CHOICE = "Install";
const NOT_NOW_CHOICE = "Not Now";
const NEVER_CHOICE = "Don't Ask Again";

export interface HookInstallPrompt {
  settingsFile: string;
  promptDismissedKey: string;
  message: string;
  installCommandTitle: string;
  isInstalled: (settings: ClaudeSettings) => boolean;
  install: () => Promise<void>;
}

export async function promptOnceToInstall(context: vscode.ExtensionContext, prompt: HookInstallPrompt): Promise<void> {
  const settings = readSettings(prompt.settingsFile);
  if (context.globalState.get<boolean>(prompt.promptDismissedKey) || settings === undefined || prompt.isInstalled(settings)) {
    return;
  }
  const choice = await vscode.window.showInformationMessage(prompt.message, INSTALL_CHOICE, NOT_NOW_CHOICE, NEVER_CHOICE);
  if (choice === INSTALL_CHOICE) {
    await prompt.install();
  } else if (choice === NEVER_CHOICE) {
    await context.globalState.update(prompt.promptDismissedKey, true);
    void vscode.window.showInformationMessage(`Run Overseer: ${prompt.installCommandTitle} from the Command Palette any time.`);
  }
}

// A missing file is an empty one; a file that isn't valid JSON is never overwritten.
export function readSettings(settingsFile: string): ClaudeSettings | undefined {
  let settingsText: string;
  try {
    settingsText = fs.readFileSync(settingsFile, "utf8");
  } catch {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(settingsText);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as ClaudeSettings) : undefined;
  } catch {
    return undefined;
  }
}

export function readSettingsOrWarn(settingsFile: string): ClaudeSettings | undefined {
  const settings = readSettings(settingsFile);
  if (settings === undefined) {
    void vscode.window.showErrorMessage(`Overseer: ${tildePath(settingsFile)} isn't a JSON object, so Overseer won't edit it.`);
  }
  return settings;
}

export function writeSettings(settingsFile: string, settings: ClaudeSettings): void {
  if (fs.existsSync(settingsFile)) {
    fs.copyFileSync(settingsFile, backupFile(settingsFile));
  }
  fs.writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
}

export function backupFile(settingsFile: string): string {
  return `${settingsFile}.overseer-backup`;
}
