import * as fs from "fs";
import * as path from "path";
import { claudeLimitsDir } from "../../src/claudeLimits";
import { LIMITS_SCRIPT, statusLineKeepingLimits } from "../../src/claudeStatusLine";
import { defaultClaudeHome } from "../../src/paths";
import {
  claudeSettingsPath,
  claudeSettingsWithLimitsPath,
  limitsScriptPath,
  ownStatusLinePath,
  writePrivateFile,
  writePrivateJson,
} from "./hostFiles";
import { parseObject } from "./protocol";

const PROJECT_SETTINGS_FILES = ["settings.json", "settings.local.json"];

// Throws for a file that is there but can't be read, so a status line in it is never taken for none.
function readSettings(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const settings = parseObject(fs.readFileSync(filePath, "utf8"));
  if (settings === undefined) {
    throw new Error("A Claude settings file is not a JSON object");
  }
  return settings;
}

function hasProjectStatusLine(folder: string, claudeHome: string): boolean {
  const userFolders = [claudeHome, defaultClaudeHome()];
  const ancestors = [path.resolve(folder)];
  while (path.dirname(ancestors[0]) !== ancestors[0]) {
    ancestors.unshift(path.dirname(ancestors[0]));
  }
  return ancestors
    .map((ancestor) => path.join(ancestor, ".claude"))
    .filter((claudeFolder) => userFolders.every((userFolder) => path.relative(claudeFolder, userFolder) !== ""))
    .some((claudeFolder) => PROJECT_SETTINGS_FILES.some((fileName) => readSettings(path.join(claudeFolder, fileName)).statusLine !== undefined));
}

// A status line given with --settings replaces the user's own, so this one runs the user's command inside it. A project's status line
// beats the user's, and giving it with --settings would raise a repository's command to the user's own, so such a session is left alone.
export function claudeSettingsFor(directory: string, claudeHome: string, folder: string): string {
  const plainSettingsPath = claudeSettingsPath(directory);
  try {
    const isClaudeHomeMoved = process.env.CLAUDE_CONFIG_DIR !== undefined;
    if (isClaudeHomeMoved || hasProjectStatusLine(folder, claudeHome)) {
      return plainSettingsPath;
    }
    const userStatusLine = readSettings(path.join(claudeHome, "settings.json")).statusLine;
    const scriptFile = limitsScriptPath(directory);
    const ownCommandFile = ownStatusLinePath(directory);
    const kept = statusLineKeepingLimits(userStatusLine, { scriptFile, limitsDir: claudeLimitsDir(claudeHome), ownCommandFile });
    if (kept === undefined) {
      return plainSettingsPath;
    }
    // A shell reads a script as it runs it, so a script in use is never written again.
    if (!fs.existsSync(scriptFile) || fs.readFileSync(scriptFile, "utf8") !== LIMITS_SCRIPT) {
      fs.writeFileSync(scriptFile, LIMITS_SCRIPT);
    }
    if (kept.ownCommand !== undefined) {
      writePrivateFile(ownCommandFile, kept.ownCommand);
    }
    writePrivateJson(claudeSettingsWithLimitsPath(directory), { ...readSettings(plainSettingsPath), statusLine: kept.statusLine });
    return claudeSettingsWithLimitsPath(directory);
  } catch {
    return plainSettingsPath;
  }
}
