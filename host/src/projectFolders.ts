import * as fs from "fs";
import * as path from "path";

const MAX_PROJECTS = 500;
const MAX_PLACES = 100;
const SKIPPED_FOLDERS = new Set(["node_modules", "system volume information"]);

export interface ProjectFolders {
  projects: string[];
  // Where a new folder may be made: the main folders and the categories in them.
  places: string[];
}

// Opening a network folder would send this account's sign-in to its server.
export function isLocalFolder(folder: string): boolean {
  return path.isAbsolute(folder) && !/^[\\/]{2}/.test(folder) && fs.existsSync(folder);
}

// Links are left out, since they can lead anywhere.
async function foldersIn(parent: string): Promise<string[]> {
  const entries = await fs.promises.readdir(parent, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && !/^[.$]/.test(entry.name) && !SKIPPED_FOLDERS.has(entry.name.toLowerCase()))
    .map(({ name }) => path.join(parent, name))
    .sort((one, other) => one.localeCompare(other));
}

function isRepository(folder: string): boolean {
  return fs.existsSync(path.join(folder, ".git"));
}

// A folder in a main folder is a project, or a category when there are repositories right inside it.
export async function findProjectFolders(mainFolders: string[]): Promise<ProjectFolders> {
  const projects = new Set<string>();
  const places = new Set<string>();
  for (const mainFolder of mainFolders.filter(isLocalFolder)) {
    places.add(mainFolder);
    for (const folder of await foldersIn(mainFolder)) {
      const innerFolders = isRepository(folder) ? [] : await foldersIn(folder);
      if (innerFolders.some(isRepository)) {
        places.add(folder);
        innerFolders.forEach((innerFolder) => projects.add(innerFolder));
      } else {
        projects.add(folder);
      }
    }
  }
  return { projects: [...projects].slice(0, MAX_PROJECTS), places: [...places].slice(0, MAX_PLACES) };
}
