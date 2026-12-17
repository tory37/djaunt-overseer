import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../..");

const WORKBENCH_HTML_KEY = "vs/code/electron-browser/workbench/workbench.html";
const WORKBENCH_CSS_LINK = '<link rel="stylesheet" href="../../../workbench/workbench.desktop.main.css">';
const PATCH_DIR_NAME = "overseer-comic";
const PATCH_LINK = `<link rel="stylesheet" href="./${PATCH_DIR_NAME}/comic.css">`;
const BACKUP_SUFFIX = ".overseer-backup";

export class WindowPatchError extends Error {}

// VS Code stores its checksums as base64 SHA-256 without padding.
export const vscodeChecksum = (content) => crypto.createHash("sha256").update(content).digest("base64").replace(/=+$/, "");

// On Windows an update installs into a new commit-named folder, and bin/code.cmd points at the current one.
export function findAppDir(installRoot) {
  const launcherPath = path.join(installRoot, "bin", "code.cmd");
  const launcher = fs.existsSync(launcherPath) ? fs.readFileSync(launcherPath, "utf8") : "";
  const versionFolder = /\.\.\\([0-9a-f]+)\\resources\\app\\/.exec(launcher)?.[1] ?? "";
  const appDir = path.join(installRoot, versionFolder, "resources", "app");
  if (!fs.existsSync(path.join(appDir, "product.json"))) {
    throw new WindowPatchError(`No VS Code app folder found under ${installRoot}`);
  }
  return appDir;
}

function workbenchPaths(installRoot) {
  const appDir = findAppDir(installRoot);
  const html = path.join(appDir, "out", ...WORKBENCH_HTML_KEY.split("/"));
  return {
    html,
    product: path.join(appDir, "product.json"),
    version: path.join(appDir, "package.json"),
    patchDir: path.join(path.dirname(html), PATCH_DIR_NAME),
  };
}

const backupOf = (filePath) => filePath + BACKUP_SUFFIX;
const isPatched = (paths) => fs.readFileSync(paths.html, "utf8").includes(PATCH_LINK);

function replaceFile(filePath, content) {
  const stagedPath = `${filePath}.overseer-staged`;
  fs.writeFileSync(stagedPath, content);
  fs.renameSync(stagedPath, filePath);
}

function copyPatchAssets(paths, assetFiles) {
  fs.mkdirSync(paths.patchDir, { recursive: true });
  for (const assetFile of assetFiles) {
    fs.copyFileSync(assetFile, path.join(paths.patchDir, path.basename(assetFile)));
  }
}

// Checks everything before the first write, so an unfamiliar VS Code build is left as it was.
export function applyPatch(installRoot, assetFiles) {
  const paths = workbenchPaths(installRoot);
  if (isPatched(paths)) {
    copyPatchAssets(paths, assetFiles);
    return "refreshed";
  }

  const originalHtml = fs.readFileSync(paths.html, "utf8");
  const originalProduct = fs.readFileSync(paths.product, "utf8");
  const originalChecksum = JSON.parse(originalProduct).checksums?.[WORKBENCH_HTML_KEY];
  if (originalHtml.split(WORKBENCH_CSS_LINK).length !== 2) {
    throw new WindowPatchError("workbench.html does not have the expected stylesheet link");
  }
  if (originalChecksum !== vscodeChecksum(originalHtml) || originalProduct.split(originalChecksum).length !== 2) {
    throw new WindowPatchError("workbench.html does not match VS Code's own checksum");
  }

  const patchedHtml = originalHtml.replace(WORKBENCH_CSS_LINK, `${WORKBENCH_CSS_LINK}\n\t\t${PATCH_LINK}`);
  copyPatchAssets(paths, assetFiles);
  fs.copyFileSync(paths.html, backupOf(paths.html));
  fs.copyFileSync(paths.product, backupOf(paths.product));
  replaceFile(paths.product, originalProduct.replace(originalChecksum, vscodeChecksum(patchedHtml)));
  replaceFile(paths.html, patchedHtml);
  return "patched";
}

export function undoPatch(installRoot) {
  const paths = workbenchPaths(installRoot);
  const patchedFiles = [paths.html, paths.product].filter((filePath) => fs.existsSync(backupOf(filePath)));
  if (patchedFiles.length === 0 && isPatched(paths)) {
    throw new WindowPatchError("The backups are missing. Reinstall VS Code to remove the patch");
  }
  for (const filePath of patchedFiles) {
    fs.renameSync(backupOf(filePath), filePath);
  }
  fs.rmSync(paths.patchDir, { recursive: true, force: true });
  return patchedFiles.length > 0 ? "restored" : "not patched";
}

export function patchStatus(installRoot) {
  const paths = workbenchPaths(installRoot);
  return { isPatched: isPatched(paths), vscodeVersion: JSON.parse(fs.readFileSync(paths.version, "utf8")).version };
}

const readSettings = (settingsPath) => (fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, "utf8")) : {});

function writeSettings(settingsPath, settings) {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
}

export function runCommand(command, { installRoot, settingsPath, assetFiles }) {
  const settings = readSettings(settingsPath);
  if (command === "--status") {
    const { isPatched: isApplied, vscodeVersion } = patchStatus(installRoot);
    return `VS Code ${vscodeVersion}: ${isApplied ? "patched" : "not patched"}, sync ${settings.isEnabled ? "on" : "off"}`;
  }
  if (command === "--undo") {
    const result = undoPatch(installRoot);
    writeSettings(settingsPath, { ...settings, isEnabled: false });
    return `Comic window ${result}. Quit VS Code completely, then open it again`;
  }
  if (command === "--sync" && !settings.isEnabled) {
    return "Comic window is off";
  }
  if (command !== "--enable" && command !== "--sync") {
    throw new WindowPatchError("Use --enable, --sync, --undo, or --status");
  }

  const result = applyPatch(installRoot, assetFiles);
  const { vscodeVersion } = patchStatus(installRoot);
  const isNewVersion = settings.vscodeVersion !== undefined && settings.vscodeVersion !== vscodeVersion;
  writeSettings(settingsPath, { isEnabled: true, vscodeVersion });
  const versionWarning = isNewVersion ? `. VS Code changed from ${settings.vscodeVersion} to ${vscodeVersion}, so check that the window still looks right` : "";
  return `Comic window ${result}. Quit VS Code completely, then open it again${versionWarning}`;
}

function bundledAssets() {
  const mediaDir = path.join(REPO_ROOT, "media");
  const fontsDir = path.join(mediaDir, "fonts");
  const fonts = fs.readdirSync(fontsDir).map((fileName) => path.join(fontsDir, fileName));
  return [path.join(SCRIPT_DIR, "comic.css"), path.join(mediaDir, "mask-logo.svg"), ...fonts];
}

function defaultInstallRoot() {
  if (process.platform !== "win32") {
    throw new WindowPatchError("The comic window is tested on Windows only");
  }
  return path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code");
}

const isRunDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isRunDirectly) {
  const [command, installRootArgument] = process.argv.slice(2);
  try {
    console.log(runCommand(command, {
      installRoot: installRootArgument ?? defaultInstallRoot(),
      settingsPath: process.env.OVERSEER_WINDOW_PATCH_SETTINGS ?? path.join(os.homedir(), ".config", "djaunt-overseer", "window-patch.json"),
      assetFiles: bundledAssets(),
    }));
  } catch (error) {
    if (!(error instanceof WindowPatchError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
