import * as fs from "fs";
import * as path from "path";

const MAX_PROJECTS = 500;
const MAX_PLACES = 100;
const MAX_FOLDERS_CHECKED = 300;
const SCAN_LIMIT_MS = 5_000;
const SKIPPED_FOLDERS = new Set(["node_modules", "system volume information"]);

export interface ProjectFolders {
  projects: string[];
  // Where a new folder may be made: the main folders and the categories in them.
  places: string[];
}

// Opening a network folder would send this account's sign-in to its server.
export function isLocalPath(folder: string): boolean {
  return path.isAbsolute(folder) && !/^[\\/]{2}/.test(folder);
}

export function isLocalFolder(folder: string): boolean {
  return isLocalPath(folder) && fs.existsSync(folder);
}

// Undefined when the folder can't be read. Links are left out, since they can lead anywhere.
async function foldersIn(parent: string): Promise<string[] | undefined> {
  const entries = await fs.promises.readdir(parent, { withFileTypes: true }).catch(() => undefined);
  return entries
    ?.filter((entry) => entry.isDirectory() && !/^[.$]/.test(entry.name) && !SKIPPED_FOLDERS.has(entry.name.toLowerCase()))
    .map(({ name }) => path.join(parent, name))
    .sort((one, other) => one.localeCompare(other));
}

// Never follows a .git that is a link, since it can lead to a network folder.
function isRepository(folder: string): Promise<boolean> {
  return fs.promises.lstat(path.join(folder, ".git")).then(() => true, () => false);
}

async function isCategory(innerFolders: string[]): Promise<boolean> {
  return (await Promise.all(innerFolders.slice(0, MAX_FOLDERS_CHECKED).map(isRepository))).includes(true);
}

// A folder in a main folder is a project, or a category when there are repositories right inside it.
async function scan(mainFolder: string): Promise<ProjectFolders> {
  const folders = await foldersIn(mainFolder);
  if (folders === undefined) {
    return { projects: [], places: [] };
  }
  const found: ProjectFolders = { projects: [], places: [mainFolder] };
  for (const folder of folders) {
    const innerFolders = (await isRepository(folder)) ? [] : ((await foldersIn(folder)) ?? []);
    if (await isCategory(innerFolders)) {
      found.places.push(folder);
      found.projects.push(...innerFolders);
    } else {
      found.projects.push(folder);
    }
  }
  return found;
}

// A drive that doesn't answer must not keep the phone waiting for the other folders.
async function scanInTime(mainFolder: string): Promise<ProjectFolders> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<ProjectFolders>((resolve) => {
    timer = setTimeout(() => resolve({ projects: [], places: [] }), SCAN_LIMIT_MS);
  });
  try {
    return await Promise.race([scan(mainFolder), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function findProjectFolders(mainFolders: string[]): Promise<ProjectFolders> {
  const found = await Promise.all(mainFolders.filter(isLocalPath).map(scanInTime));
  const projects = new Set(found.flatMap((folders) => folders.projects));
  const places = new Set(found.flatMap((folders) => folders.places));
  return { projects: [...projects].slice(0, MAX_PROJECTS), places: [...places].slice(0, MAX_PLACES) };
}
