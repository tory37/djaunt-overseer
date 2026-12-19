import { randomUUID } from "crypto";
import * as fs from "fs";
import { open } from "fs/promises";
import * as path from "path";
import { PhoneError } from "./phoneProtocol";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const KEPT_MS = 30 * 24 * 60 * 60_000;
const MAX_NAME_CHARS = 100;
const DEFAULT_NAME = "file";
const OWNER_ONLY_FILE_MODE = 0o600;
// Not allowed in a Windows file name, a quote in the prompt that names the file, invisible, or changing the reading order.
const UNSAFE_NAME_CHARACTERS = /[<>:"/\\|?*`'\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

// The phone's name for a file, as a plain name that stays inside its folder.
export function safeFileName(name: string): string {
  const cleaned = name.normalize("NFC").replace(UNSAFE_NAME_CHARACTERS, "_").replace(/\s+/g, " ").trim();
  const extension = path.win32.extname(cleaned).slice(0, MAX_NAME_CHARS / 2);
  const stem = Array.from(cleaned.slice(0, cleaned.length - extension.length)).slice(0, MAX_NAME_CHARS - extension.length).join("");
  const shortened = `${stem}${extension}`.replace(/[. ]+$/, "");
  if (shortened === "") {
    return DEFAULT_NAME;
  }
  return WINDOWS_DEVICE_NAME.test(shortened) ? `_${shortened}` : shortened;
}

// Files that a phone sent, each in a folder of its own, so a name never replaces an earlier file.
export class PhoneUploads {
  constructor(private readonly folder: string, private readonly nowMs: () => number) {}

  async save(name: string, content: AsyncIterable<Buffer>, permit: AbortSignal): Promise<string> {
    this.removeOld();
    const ownFolder = path.join(this.folder, randomUUID());
    const filePath = path.join(ownFolder, safeFileName(name));
    await fs.promises.mkdir(ownFolder, { recursive: true });
    try {
      const file = await open(filePath, "wx", OWNER_ONLY_FILE_MODE);
      try {
        let sizeBytes = 0;
        for await (const chunk of content) {
          permit.throwIfAborted();
          sizeBytes += chunk.length;
          if (sizeBytes > MAX_UPLOAD_BYTES) {
            throw new PhoneError("tooLarge", "A file can be up to 50 MB");
          }
          await file.writeFile(chunk);
        }
      } finally {
        await file.close();
      }
      permit.throwIfAborted();
      return filePath;
    } catch (error) {
      await fs.promises.rm(ownFolder, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  removeOld(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.folder);
    } catch {
      return;
    }
    for (const name of names) {
      const ownFolder = path.join(this.folder, name);
      try {
        if (this.nowMs() - fs.statSync(ownFolder).mtimeMs > KEPT_MS) {
          fs.rmSync(ownFolder, { recursive: true, force: true });
        }
      } catch {
        // Something still reads it, so it stays until the next time.
      }
    }
  }
}