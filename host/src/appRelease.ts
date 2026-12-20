import * as fs from "fs";
import * as path from "path";
import { parseObject } from "./protocol";

const RELEASE_FILE_NAME = "release.json";
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const APK_NAME_PATTERN = /^[\w-][\w.-]*\.apk$/;

export interface ReleaseNote {
  versionCode: number;
  versionName: string;
  text: string;
}

export interface AppRelease {
  versionCode: number;
  versionName: string;
  sizeBytes: number;
  sha256: string;
  notes: ReleaseNote[];
}

export interface PublishedApp {
  release: AppRelease;
  apkPath: string;
}

function isReleaseNote(value: unknown): value is ReleaseNote {
  const { versionCode, versionName, text } = (value ?? {}) as Partial<ReleaseNote>;
  return Number.isSafeInteger(versionCode) && typeof versionName === "string" && typeof text === "string";
}

// `mobile/scripts/publish-app.mjs` writes this folder. An APK that isn't the one its release file describes is never offered.
export async function readPublishedApp(appFolder: string): Promise<PublishedApp | undefined> {
  try {
    const saved = parseObject(await fs.promises.readFile(path.join(appFolder, RELEASE_FILE_NAME), "utf8"));
    const { versionCode, versionName, sizeBytes, sha256, apkFile, notes } = (saved ?? {}) as Partial<AppRelease & { apkFile: string }>;
    const isReadable =
      Number.isSafeInteger(versionCode) &&
      typeof versionName === "string" &&
      typeof sha256 === "string" &&
      SHA256_PATTERN.test(sha256) &&
      typeof apkFile === "string" &&
      APK_NAME_PATTERN.test(apkFile);
    if (!isReadable) {
      return undefined;
    }
    const apkPath = path.join(appFolder, apkFile);
    const apk = await fs.promises.stat(apkPath);
    if (!apk.isFile() || apk.size !== sizeBytes) {
      return undefined;
    }
    const release = { versionCode: versionCode as number, versionName, sizeBytes, sha256, notes: Array.isArray(notes) ? notes.filter(isReleaseNote) : [] };
    return { release, apkPath };
  } catch {
    return undefined;
  }
}