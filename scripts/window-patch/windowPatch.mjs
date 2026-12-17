import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../..");

const WORKBENCH_HTML_KEY = "vs/code/electron-browser/workbench/workbench.html";
const WORKBENCH_CSS_LINK = '<link rel="stylesheet" href="../../../workbench/workbench.desktop.main.css">';
const PATCH_DIR_NAME = "overseer-comic";
const PATCH_LINK = `<link rel="stylesheet" href="./${PATCH_DIR_NAME}/comic.css">`;
const PATCH_LINE = `\n\t\t${PATCH_LINK}`;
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
  const patchedHtml = originalHtml.replace(WORKBENCH_CSS_LINK, `${WORKBENCH_CSS_LINK}${PATCH_LINE}`);
  // A run stopped between its two writes leaves product.json already pointing at the patched html.
  const isHalfDone = originalChecksum === vscodeChecksum(patchedHtml) && hasCurrentBackups(paths, patchedHtml, originalProduct);
  if (!isHalfDone && (originalChecksum !== vscodeChecksum(originalHtml) || originalProduct.split(originalChecksum).length !== 2)) {
    throw new WindowPatchError("workbench.html does not match VS Code's own checksum");
  }

  copyPatchAssets(paths, assetFiles);
  if (!isHalfDone) {
    fs.copyFileSync(paths.html, backupOf(paths.html));
    fs.copyFileSync(paths.product, backupOf(paths.product));
    replaceFile(paths.product, originalProduct.replace(originalChecksum, vscodeChecksum(patchedHtml)));
  }
  replaceFile(paths.html, patchedHtml);
  return "patched";
}

export function undoPatch(installRoot) {
  const paths = workbenchPaths(installRoot);
  const liveHtml = fs.readFileSync(paths.html, "utf8");
  const liveProduct = fs.readFileSync(paths.product, "utf8");
  const canRestore = hasCurrentBackups(paths, liveHtml, liveProduct);
  // Old backups go only when the live install is whole; a stopped undo leaves one backup that is still needed.
  const isLiveWhole = JSON.parse(liveProduct).checksums?.[WORKBENCH_HTML_KEY] === vscodeChecksum(liveHtml);
  if (!canRestore && (liveHtml.includes(PATCH_LINK) || !isLiveWhole)) {
    throw new WindowPatchError("The backups are missing or out of date. Reinstall VS Code to remove the patch");
  }
  for (const filePath of [paths.html, paths.product]) {
    if (canRestore) fs.renameSync(backupOf(filePath), filePath);
    else fs.rmSync(backupOf(filePath), { force: true });
  }
  fs.rmSync(paths.patchDir, { recursive: true, force: true });
  return canRestore ? "restored" : "not patched";
}

// Backups count only if the live files are them, patched or not, even half way: an in-place VS Code update replaces the
// files but leaves old backups.
function hasCurrentBackups(paths, liveHtml, liveProduct) {
  if (![paths.html, paths.product].every((filePath) => fs.existsSync(backupOf(filePath)))) return false;
  const backupHtml = fs.readFileSync(backupOf(paths.html), "utf8");
  const backupProduct = fs.readFileSync(backupOf(paths.product), "utf8");
  const htmlVersions = [backupHtml, backupHtml.replace(WORKBENCH_CSS_LINK, `${WORKBENCH_CSS_LINK}${PATCH_LINE}`)];
  const productVersions = htmlVersions.map((html) => backupProduct.replace(vscodeChecksum(backupHtml), vscodeChecksum(html)));
  return htmlVersions.includes(liveHtml) && productVersions.includes(liveProduct);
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
  writeSettings(settingsPath, { ...settings, isEnabled: true, vscodeVersion });
  const versionWarning = isNewVersion ? `. VS Code changed from ${settings.vscodeVersion} to ${vscodeVersion}, so check that the window still looks right` : "";
  // A refresh only copies the stylesheet and assets, which VS Code reads on the next window reload.
  const nextStep = result === "refreshed" ? "Reload the window to see stylesheet changes" : "Quit VS Code completely, then open it again";
  return `Comic window ${result}. ${nextStep}${versionWarning}`;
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

// Node resolves the module through junctions and links, so compare real paths.
const isRunDirectly = process.argv[1] !== undefined && fs.existsSync(process.argv[1])
  && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));

if (isRunDirectly) {
  const [command, installRootArgument] = process.argv.slice(2);
  try {
    console.log(runCommand(command, {
      installRoot: installRootArgument ?? defaultInstallRoot(),
      settingsPath: process.env.OVERSEER_WINDOW_PATCH_SETTINGS ?? path.join(os.homedir(), ".config", "djaunt-overseer", "window-patch.json"),
      assetFiles: bundledAssets(),
    }));
  } catch (error) {
    console.error(error instanceof WindowPatchError ? error.message : `Comic window failed: ${error.message}`);
    process.exit(1);
  }
}
