import * as fs from "fs";
import * as path from "path";
import { isProcessAlive } from "../../src/processTable";
import { parseObject } from "./protocol";

const LIVE_FILE_PATTERN = /^\d+\.json$/;

// What a running Claude writes about itself to sessions/<pid>.json.
export interface ClaudeLiveFile {
  file: string;
  pid: number;
  sessionId: string;
  status: string | undefined;
  kind: string | undefined;
  entrypoint: string | undefined;
  // When Windows created the process, in the exact units Windows keeps.
  processStart: string | undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function readClaudeLiveFiles(claudeHome: string): Promise<ClaudeLiveFile[]> {
  const directory = path.join(claudeHome, "sessions");
  const fileNames = (await fs.promises.readdir(directory).catch(() => [])).filter((fileName) => LIVE_FILE_PATTERN.test(fileName));
  const liveFiles: ClaudeLiveFile[] = [];
  for (const fileName of fileNames) {
    const file = path.join(directory, fileName);
    const fileText = await fs.promises.readFile(file, "utf8").catch(() => "");
    // A crash can leave the file padded with NULs.
    const { pid, sessionId, status, kind, entrypoint, procStart } = parseObject(fileText.replace(/\0+$/, "")) ?? {};
    if (typeof pid === "number" && typeof sessionId === "string" && isProcessAlive(pid)) {
      liveFiles.push({
        file,
        pid,
        sessionId,
        status: textOf(status),
        kind: textOf(kind),
        entrypoint: textOf(entrypoint),
        processStart: textOf(procStart),
      });
    }
  }
  return liveFiles;
}
