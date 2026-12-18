import * as fs from "fs";

const RECENT_FOLDER_LIMIT = 12;

export interface FolderUse {
  startCwd: string;
  resumeCwd: string | undefined;
}

// Folders someone chose come first, then those of the newest sessions.
export function recentFolders(chosenFolders: string[], sessions: FolderUse[]): string[] {
  const folders = new Set(chosenFolders);
  for (const { resumeCwd, startCwd } of sessions) {
    if (folders.size >= RECENT_FOLDER_LIMIT) {
      break;
    }
    const folder = resumeCwd ?? startCwd;
    if (!folders.has(folder) && fs.existsSync(folder)) {
      folders.add(folder);
    }
  }
  return [...folders].slice(0, RECENT_FOLDER_LIMIT);
}
