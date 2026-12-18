import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import { withoutParentAppEnv } from "../host/src/hiddenStart";
import { BUILD_FILE_NAME, HOST_SCRIPT_NAME, HostBuild, readHostBuild } from "../host/src/hostFiles";
import { Environment } from "./loginShell";

const runFile = promisify(execFile);
const OLDEST_NODE_MAJOR = 22;
const CHECK_TIMEOUT_MS = 20_000;
const INSTALL_TIMEOUT_MS = 5 * 60_000;
const MAX_NPM_OUTPUT_BYTES = 16 * 1024 * 1024;
const BUILDS_DIR_NAME = "versions";
const UNFINISHED_DIR_NAME = "installing";
const NPM_SCRIPT_PATH = path.join("node_modules", "npm", "bin", "npm-cli.js");
const NPM_INSTALL_ARGS = ["ci", "--omit=dev", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", "--fetch-retries=1"];
const NETWORK_FAILURE = /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|ERR_SOCKET_TIMEOUT|EIDLETIMEOUT)\b/;
const NPM_REASON_LINE = /^npm (?:error|ERR!) (?!code |errno |syscall |A complete log)(\S.*)$/m;
const NODE_NEEDED = `Overseer Mobile needs Node.js ${OLDEST_NODE_MAJOR} or later`;

export interface NodeTools {
  nodePath: string;
  npmScript: string;
}

export interface InstalledHost {
  build: HostBuild;
  buildDir: string;
}

function searchDirs(environment: Environment): string[] {
  const searchPath = Object.entries(environment).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  const defaultDirs = environment.ProgramFiles === undefined ? [] : [path.join(environment.ProgramFiles, "nodejs")];
  return [...searchPath.split(";").filter((directory) => directory !== ""), ...defaultDirs];
}

// A version manager puts a shim or a temporary link on PATH, so node itself is asked where it really is.
async function askNode(nodeOnPath: string, environment: Environment): Promise<{ execPath: string; version: string }> {
  try {
    const { stdout } = await runFile(nodeOnPath, ["-p", "JSON.stringify({ execPath: process.execPath, version: process.versions.node })"], {
      env: withoutParentAppEnv(environment),
      timeout: CHECK_TIMEOUT_MS,
      windowsHide: true,
    });
    return JSON.parse(stdout) as { execPath: string; version: string };
  } catch (error) {
    throw new Error(`Node.js at ${nodeOnPath} did not start.`, { cause: error });
  }
}

export async function findNodeTools(environment: Environment): Promise<NodeTools> {
  const directories = searchDirs(environment);
  const nodeDir = directories.find((directory) => fs.existsSync(path.join(directory, "node.exe")));
  if (nodeDir === undefined) {
    throw new Error(`${NODE_NEEDED}, and it was not found. Install it, then restart VS Code.`);
  }
  const { execPath, version } = await askNode(path.join(nodeDir, "node.exe"), environment);
  if (Number.parseInt(version, 10) < OLDEST_NODE_MAJOR) {
    throw new Error(`${NODE_NEEDED}. This computer has ${version}.`);
  }
  const nodePath = fs.realpathSync.native(execPath);
  const npmScript = [path.dirname(nodePath), ...directories]
    .map((directory) => path.join(directory, NPM_SCRIPT_PATH))
    .find((candidate) => fs.existsSync(candidate));
  if (npmScript === undefined) {
    throw new Error("Overseer Mobile needs npm, and it was not found. Reinstall Node.js with npm, then restart VS Code.");
  }
  return { nodePath, npmScript };
}

export function npmFailureReason(npmOutput: string): string {
  if (NETWORK_FAILURE.test(npmOutput)) {
    return "npm could not reach its registry. Check the network connection, then turn Overseer Mobile on again.";
  }
  const reason = NPM_REASON_LINE.exec(npmOutput)?.[1].trim();
  return `npm could not install the host's terminal package${reason === undefined ? "." : `: ${reason}`}`;
}

async function installNativePackage(tools: NodeTools, buildDir: string, environment: Environment): Promise<void> {
  try {
    await runFile(tools.nodePath, [tools.npmScript, ...NPM_INSTALL_ARGS], {
      cwd: buildDir,
      env: withoutParentAppEnv(environment),
      timeout: INSTALL_TIMEOUT_MS,
      maxBuffer: MAX_NPM_OUTPUT_BYTES,
      windowsHide: true,
    });
  } catch (error) {
    const { stdout = "", stderr = "", killed } = error as { stdout?: string; stderr?: string; killed?: boolean };
    const reason = killed ? "npm took too long to install the host's terminal package." : npmFailureReason(`${stderr}\n${stdout}`);
    throw new Error(reason, { cause: error });
  }
}

async function checkTerminalStarts(tools: NodeTools, buildDir: string, environment: Environment): Promise<void> {
  try {
    await runFile(tools.nodePath, [path.join(buildDir, HOST_SCRIPT_NAME), "check"], {
      env: withoutParentAppEnv(environment),
      timeout: CHECK_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch (error) {
    const { stderr = "" } = error as { stderr?: string };
    throw new Error(`The host can't open a terminal on this computer. ${stderr.trim().split("\n")[0]}`.trim(), { cause: error });
  }
}

function buildDirOf(directory: string, build: HostBuild): string {
  return path.join(directory, BUILDS_DIR_NAME, build.contentHash);
}

function installedBuilds(directory: string): HostBuild[] {
  const buildsDir = path.join(directory, BUILDS_DIR_NAME);
  const names = fs.existsSync(buildsDir) ? fs.readdirSync(buildsDir) : [];
  return names.map((name) => readHostBuild(path.join(buildsDir, name))).filter((build) => build !== undefined);
}

export function hasUnfinishedInstall(directory: string): boolean {
  return fs.existsSync(path.join(directory, UNFINISHED_DIR_NAME));
}

export function removeUnfinishedInstall(directory: string): Promise<void> {
  return fs.promises.rm(path.join(directory, UNFINISHED_DIR_NAME), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function install(shippedDir: string, shipped: HostBuild, directory: string, tools: NodeTools, environment: Environment): Promise<void> {
  const isNewDirectory = !fs.existsSync(directory);
  const unfinishedDir = path.join(directory, UNFINISHED_DIR_NAME);
  try {
    await removeUnfinishedInstall(directory);
    await fs.promises.cp(shippedDir, unfinishedDir, { recursive: true });
    await installNativePackage(tools, unfinishedDir, environment);
    await checkTerminalStarts(tools, unfinishedDir, environment);
    await fs.promises.mkdir(path.join(directory, BUILDS_DIR_NAME), { recursive: true });
    await fs.promises.rename(unfinishedDir, buildDirOf(directory, shipped));
  } catch (error) {
    await (isNewDirectory
      ? fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      : removeUnfinishedInstall(directory));
    throw error;
  }
}

// VS Code windows with different Overseer versions agree on the newest build, so they don't keep replacing each other's host.
export async function ensureNewestHost(
  shippedDir: string,
  directory: string,
  tools: NodeTools,
  environment: Environment,
  log: (message: string) => void,
): Promise<InstalledHost> {
  const shipped = readHostBuild(shippedDir);
  if (shipped === undefined) {
    throw new Error("This copy of Overseer is missing the host's files. Reinstall Overseer.");
  }
  const installed = installedBuilds(directory).sort((first, second) => second.builtAtMs - first.builtAtMs);
  const [newestInstalled] = installed;
  if (newestInstalled !== undefined && newestInstalled.builtAtMs >= shipped.builtAtMs) {
    return { build: newestInstalled, buildDir: buildDirOf(directory, newestInstalled) };
  }
  const shippedHost = { build: shipped, buildDir: buildDirOf(directory, shipped) };
  if (installed.some((build) => build.contentHash === shipped.contentHash)) {
    fs.writeFileSync(path.join(shippedHost.buildDir, BUILD_FILE_NAME), JSON.stringify(shipped));
  } else {
    log(`Installing host ${shipped.contentHash} in ${directory}`);
    await install(shippedDir, shipped, directory, tools, environment);
  }
  return shippedHost;
}

export async function removeOtherBuilds(directory: string, keptBuild: HostBuild): Promise<void> {
  for (const build of installedBuilds(directory)) {
    if (build.contentHash !== keptBuild.contentHash) {
      await fs.promises.rm(buildDirOf(directory, build), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
