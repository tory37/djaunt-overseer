import * as fs from "fs";
import * as path from "path";

const LOCK_FILE_NAME = "host.lock";
const LOCK_WAIT_MS = 5_000;
const LOCK_POLL_MS = 100;
// libuv's UV_FS_O_EXLOCK, which Node does not export: Windows lets no other process open the file, and frees it on a crash.
const OPEN_EXCLUSIVELY = 0x10000000;

export async function lockHostDir(directory: string): Promise<() => void> {
  const lockPath = path.join(directory, LOCK_FILE_NAME);
  const exclusiveFlag = process.platform === "win32" ? OPEN_EXCLUSIVELY : 0;
  const deadlineMs = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const lockFile = fs.openSync(lockPath, fs.constants.O_RDWR | fs.constants.O_CREAT | exclusiveFlag);
      return () => fs.closeSync(lockFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || Date.now() > deadlineMs) {
        throw new Error(`Another host is running in ${directory}`, { cause: error });
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    }
  }
}