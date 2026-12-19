// Builds the signed app and hands it to the host on this computer, which offers it to the phone:
//   node mobile/scripts/publish-app.mjs --notes "What changed" [--host-dir <folder>]
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parseArgs } from "util";
import { publishRelease, readRelease } from "./releaseFolder.mjs";
import { javaTool, REPO_DIR } from "./signingKey.mjs";

const MOBILE_DIR = path.join(REPO_DIR, "mobile");
const OUTPUT_DIR = path.join(MOBILE_DIR, "app", "build", "outputs", "apk", "release");
const APP_FOLDER_NAME = "app";

// The same folder as `hostDir` in host/src/hostEndpoint.ts.
function defaultHostDir() {
  const usualDir = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "OverseerHost") : path.join(os.homedir(), ".overseer-host");
  return process.env.OVERSEER_HOST_DIR || usualDir;
}

function newestBuildTool(fileName) {
  const sdkDir = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  if (!sdkDir) {
    throw new Error("Set ANDROID_HOME to the Android SDK folder.");
  }
  const toolsDir = path.join(sdkDir, "build-tools");
  const [newest] = fs.readdirSync(toolsDir).sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
  return path.join(toolsDir, newest, fileName);
}

function commitCount() {
  return Number(execFileSync("git", ["-C", REPO_DIR, "rev-list", "--count", "HEAD"], { encoding: "utf8" }));
}

function buildRelease(versionCode) {
  const wrapperJar = path.join(MOBILE_DIR, "gradle", "wrapper", "gradle-wrapper.jar");
  const gradleArguments = ["--no-daemon", "--console=plain", ":app:assembleRelease", `-PoverseerVersionCode=${versionCode}`];
  execFileSync(javaTool("java"), ["-jar", wrapperJar, ...gradleArguments], { cwd: MOBILE_DIR, stdio: "inherit" });
  const { elements } = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, "output-metadata.json"), "utf8"));
  const apkSource = path.join(OUTPUT_DIR, elements[0].outputFile);
  try {
    execFileSync(javaTool("java"), ["-jar", newestBuildTool(path.join("lib", "apksigner.jar")), "verify", apkSource], { stdio: "ignore" });
  } catch {
    throw new Error("The APK isn't signed. Run `node mobile/scripts/create-signing-key.mjs` first.");
  }
  return { apkSource, versionCode: elements[0].versionCode, versionName: elements[0].versionName };
}

async function publish() {
  const { values } = parseArgs({ options: { notes: { type: "string" }, "host-dir": { type: "string" } } });
  const text = values.notes?.trim();
  if (!text) {
    throw new Error('Say what changed: --notes "..."');
  }
  const appDir = path.join(path.resolve(values["host-dir"] ?? defaultHostDir()), APP_FOLDER_NAME);
  const publishedCode = readRelease(appDir)?.versionCode ?? 0;
  const build = buildRelease(Math.max(commitCount(), publishedCode + 1));
  const { versionName } = await publishRelease({ appDir, text, ...build });
  console.log(`Version ${versionName} is in ${appDir}.`);
}

publish().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
