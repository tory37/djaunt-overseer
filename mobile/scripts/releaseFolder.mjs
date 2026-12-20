import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { pipeline } from "stream/promises";

const RELEASE_FILE_NAME = "release.json";
const MAX_KEPT_NOTES = 30;

export function readRelease(appDir) {
  const releaseFile = path.join(appDir, RELEASE_FILE_NAME);
  return fs.existsSync(releaseFile) ? JSON.parse(fs.readFileSync(releaseFile, "utf8")) : undefined;
}

async function sha256Of(file) {
  const hash = createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}

// The release file changes last and in one step, so the host never offers half a release.
export async function publishRelease({ appDir, apkSource, versionCode, versionName, text }) {
  const previous = readRelease(appDir);
  if (previous !== undefined && versionCode <= previous.versionCode) {
    throw new Error(`Version ${versionName} isn't newer than the published ${previous.versionName}.`);
  }
  fs.mkdirSync(appDir, { recursive: true });
  const apkFile = `overseer-mobile-${versionCode}.apk`;
  const apkPath = path.join(appDir, apkFile);
  fs.copyFileSync(apkSource, apkPath);
  const release = {
    versionCode,
    versionName,
    apkFile,
    sizeBytes: fs.statSync(apkPath).size,
    sha256: await sha256Of(apkPath),
    notes: [{ versionCode, versionName, text }, ...(previous?.notes ?? [])].slice(0, MAX_KEPT_NOTES),
  };
  const releaseFile = path.join(appDir, RELEASE_FILE_NAME);
  fs.writeFileSync(`${releaseFile}.tmp`, `${JSON.stringify(release, null, 2)}\n`);
  fs.renameSync(`${releaseFile}.tmp`, releaseFile);
  if (previous !== undefined && previous.apkFile !== apkFile) {
    fs.rmSync(path.join(appDir, path.basename(previous.apkFile)), { force: true });
  }
  return release;
}
