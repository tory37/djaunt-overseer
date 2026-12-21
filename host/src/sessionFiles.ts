import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import { ChatMessage, FileKind, FileReference, FolderEntry, FolderListing, PhoneError } from "./phoneProtocol";
import { isLocalPath } from "./projectFolders";

export const MAX_FILES_PER_MESSAGE = 12;
const MAX_RECENT_DIRS = 50;
const MAX_MENTIONS_PER_MESSAGE = 40;
const MAX_LISTED_ENTRIES = 2_000;
const TEXT_SNIFF_BYTES = 8 * 1024;
const MAX_SNIFFED_TEXT_BYTES = 1024 * 1024;
const LOOKUP_KEPT_MS = 5_000;
const MAX_KEPT_LOOKUPS = 5_000;
const NUL_BYTE = 0;

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);
const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "log", "csv", "tsv", "json", "jsonl", "json5", "yaml", "yml", "toml", "ini", "cfg", "conf", "xml", "html", "htm",
  "css", "scss", "less", "js", "mjs", "cjs", "ts", "mts", "cts", "tsx", "jsx", "vue", "svelte", "kt", "kts", "java", "gradle", "groovy",
  "py", "rb", "go", "rs", "c", "h", "cc", "cpp", "hpp", "cs", "swift", "m", "php", "lua", "r", "dart", "scala", "sh", "bash", "zsh",
  "fish", "ps1", "psm1", "bat", "cmd", "sql", "graphql", "proto", "properties", "lock", "diff", "patch", "svg", "tex", "rst", "adoc",
  "glsl", "wgsl", "hlsl", "frag", "vert", "shader", "gitignore", "editorconfig", "dockerfile", "makefile", "csproj", "sln",
]);
const MARKDOWN_EXTENSIONS = new Set(["md", "markdown"]);
const IMAGE_CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};
const REFUSED_NAMES = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk)$/i,
  /^id_(rsa|ed25519|ecdsa)/i,
  /^\.(npmrc|netrc|git-credentials)$/i,
  /^credentials/i,
  /secret/i,
  /service-account.*\.json$/i,
  /^google-services\.json$/i,
  /^\.credentials\.json$/i,
];
const GIT_FOLDER = ".git";
const REFUSED_FOLDERS = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".overseer-mobile", GIT_FOLDER]);
const UNLISTED_CONTENT_FOLDERS = new Set([GIT_FOLDER, "node_modules"]);
const TOOL_PATH_FIELD = /(?<!\\)"(?:file_path|path|notebook_path|AbsolutePath)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
const MARKDOWN_LINK = /\[[^\]\n]*\]\(<?([^)>\n]+?)>?\)/g;
const SPAN_OR_WORD = /`([^`\n]+)`|([^\s`"'<>|]+)/g;
const LINE_SUFFIX = /(?<=[^:]):\d+(?:[-:]\d+)*$/;
const WRAPPING_START = /^[*_~("'[<]+/;
const TRAILING_MARKS = /[*_~"'\]>.,;:!?]+$/;
const EXTENSION = /\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,10}$/;
const BARE_NAME = /^[\w@+-][\w.@+()-]*$/;
const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;
const GIT_BASH_ABSOLUTE = /^\/([A-Za-z])(?:\/(.*))?$/;

const realPathOf = promisify(fs.realpath.native);

export type PathMention = { isAbsolute: boolean; path: string };

interface FoundPath {
  realPath: string;
  isFile: boolean;
  isFolder: boolean;
  sizeBytes: number;
}

export interface ServableFile {
  realPath: string;
  name: string;
  sizeBytes: number;
  device: number;
  inode: number;
}

function extensionOf(name: string): string {
  return path.extname(name).slice(1).toLowerCase();
}

// Windows compares names without case.
export function pathKey(filePath: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? filePath.toLowerCase() : filePath;
}

export function isInside(child: string, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const relative = paths.relative(pathKey(folder, platform), pathKey(child, platform));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative));
}

export function isRefusedName(name: string): boolean {
  return REFUSED_NAMES.some((pattern) => pattern.test(name));
}

function foldersOf(filePath: string): string[] {
  return filePath.split(/[\\/]/).slice(0, -1).map((folder) => folder.toLowerCase());
}

// Refused by its own name, or by any folder it is in.
export function isRefusedPath(filePath: string): boolean {
  return isRefusedName(path.basename(filePath)) || foldersOf(filePath).some((folder) => REFUSED_FOLDERS.has(folder));
}

// Undefined when the name alone can't tell, so the content decides.
export function kindByName(name: string): FileKind | undefined {
  const extension = extensionOf(name);
  if (IMAGE_EXTENSIONS.has(extension)) {
    return "image";
  }
  if (TEXT_EXTENSIONS.has(extension)) {
    return "text";
  }
  return extension === "" ? undefined : "other";
}

export function contentTypeOf(name: string, kind: FileKind): string {
  const extension = extensionOf(name);
  if (kind === "image") {
    return IMAGE_CONTENT_TYPES[extension] ?? "application/octet-stream";
  }
  if (kind === "text") {
    return MARKDOWN_EXTENSIONS.has(extension) ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8";
  }
  return "application/octet-stream";
}

export async function fileKindOf(filePath: string, sizeBytes: number): Promise<FileKind> {
  const kind = kindByName(path.basename(filePath));
  if (kind !== undefined) {
    return kind;
  }
  if (sizeBytes >= MAX_SNIFFED_TEXT_BYTES) {
    return "other";
  }
  try {
    const file = await fs.promises.open(filePath, "r");
    try {
      const start = Buffer.alloc(Math.min(TEXT_SNIFF_BYTES, sizeBytes));
      const { bytesRead } = await file.read(start, 0, start.length, 0);
      return start.subarray(0, bytesRead).includes(NUL_BYTE) ? "other" : "text";
    } finally {
      await file.close();
    }
  } catch {
    return "other";
  }
}

function countOf(text: string, character: string): number {
  return text.split(character).length - 1;
}

// Markdown marks, quotes, sentence punctuation and a :line suffix around a path. A closing bracket stays when the name opens one.
function withoutDecoration(raw: string): string {
  let cleaned = raw.trim().replace(WRAPPING_START, "");
  for (let isChanged = true; isChanged; ) {
    const unpunctuated = cleaned.replace(TRAILING_MARKS, "");
    const isUnbalanced = unpunctuated.endsWith(")") && countOf(unpunctuated, ")") > countOf(unpunctuated, "(");
    const trimmed = (isUnbalanced ? unpunctuated.slice(0, -1) : unpunctuated).replace(LINE_SUFFIX, "");
    isChanged = trimmed !== cleaned;
    cleaned = trimmed;
  }
  return cleaned;
}

// What a piece of text names, in the host's own path form. isExact: a tool's own field, taken as it is.
export function mentionOf(raw: string, platform: NodeJS.Platform = process.platform, isExact = false): PathMention | undefined {
  const text = isExact ? raw.trim() : withoutDecoration(raw);
  if (text === "" || text.includes("\0") || text.includes("://") || text.startsWith("~")) {
    return undefined;
  }
  if (platform === "win32") {
    if (WINDOWS_ABSOLUTE.test(text)) {
      return text.slice(2).includes(":") ? undefined : { isAbsolute: true, path: path.win32.normalize(text) };
    }
    const gitBash = GIT_BASH_ABSOLUTE.exec(text);
    if (gitBash !== null) {
      const [, drive, rest = ""] = gitBash;
      return { isAbsolute: true, path: path.win32.normalize(`${drive.toUpperCase()}:\\${rest}`) };
    }
    if (/^[\\/]/.test(text) || text.includes(":")) {
      return undefined;
    }
  } else if (text.startsWith("/")) {
    return text.startsWith("//") ? undefined : { isAbsolute: true, path: path.posix.normalize(text) };
  }
  const relative = platform === "win32" ? text : text.replace(/\\/g, "/");
  const hasSeparator = /[\\/]/.test(relative);
  const isPathLike = /^\.{1,2}[\\/]/.test(relative) || (hasSeparator && EXTENSION.test(relative));
  const isBareName = !hasSeparator && BARE_NAME.test(relative) && EXTENSION.test(relative);
  return isExact || isPathLike || isBareName ? { isAbsolute: false, path: relative } : undefined;
}

function uniqueMentions(mentions: (PathMention | undefined)[]): PathMention[] {
  const unique = new Map<string, PathMention>();
  for (const mention of mentions) {
    if (mention !== undefined && !unique.has(mention.path)) {
      unique.set(mention.path, mention);
    }
  }
  return [...unique.values()].slice(0, MAX_MENTIONS_PER_MESSAGE);
}

export function mentionsInText(text: string, platform: NodeJS.Platform = process.platform): PathMention[] {
  const linked = text.replace(MARKDOWN_LINK, (_link, target: string) => ` \`${target.replace(/#.*$/, "")}\` `);
  const mentions: (PathMention | undefined)[] = [];
  for (const [, span, word] of linked.matchAll(SPAN_OR_WORD)) {
    if (span === undefined) {
      mentions.push(mentionOf(word, platform));
    } else {
      // A span can be a command that names a file, but the words of an absolute path with spaces name nothing.
      const whole = mentionOf(span, platform);
      const spanWords = whole?.isAbsolute === true ? [] : span.split(/\s+/).map((spanWord) => mentionOf(spanWord, platform));
      mentions.push(whole, ...spanWords);
    }
  }
  return uniqueMentions(mentions);
}

export function mentionsInToolInput(input: string, platform: NodeJS.Platform = process.platform): PathMention[] {
  const values = [...input.matchAll(TOOL_PATH_FIELD)].map(([, encoded]) => {
    try {
      return JSON.parse(`"${encoded}"`) as string;
    } catch {
      return "";
    }
  });
  return uniqueMentions(values.map((value) => mentionOf(value, platform, true)));
}

function mentionsOf(message: ChatMessage): PathMention[] {
  if (message.kind === "assistant") {
    return mentionsInText(message.text);
  }
  return message.kind === "toolCall" ? mentionsInToolInput(message.input) : [];
}

// A short-lived memory of what a path is, so paging a chat doesn't look up the same files again and again.
class PathLookups {
  private readonly foundByKey = new Map<string, { atMs: number; found: FoundPath | undefined }>();

  async find(filePath: string): Promise<FoundPath | undefined> {
    const key = pathKey(filePath);
    const kept = this.foundByKey.get(key);
    if (kept !== undefined && Date.now() - kept.atMs < LOOKUP_KEPT_MS) {
      return kept.found;
    }
    if (this.foundByKey.size >= MAX_KEPT_LOOKUPS) {
      this.foundByKey.clear();
    }
    const found = await lookUp(filePath);
    this.foundByKey.set(key, { atMs: Date.now(), found });
    return found;
  }
}

async function lookUp(filePath: string): Promise<FoundPath | undefined> {
  if (!isLocalPath(filePath)) {
    return undefined;
  }
  try {
    const realPath = await realPathOf(filePath);
    const stats = await fs.promises.stat(realPath);
    return { realPath, isFile: stats.isFile(), isFolder: stats.isDirectory(), sizeBytes: stats.size };
  } catch {
    return undefined;
  }
}

async function realPathOrSame(filePath: string): Promise<string> {
  return realPathOf(filePath).catch(() => path.resolve(filePath));
}

function notFound(): PhoneError {
  return new PhoneError("notFound", "There is no such file");
}

function byFolderThenName(one: fs.Dirent, other: fs.Dirent): number {
  if (one.isDirectory() !== other.isDirectory()) {
    return one.isDirectory() ? -1 : 1;
  }
  const [oneName, otherName] = [one.name.toLowerCase(), other.name.toLowerCase()];
  if (oneName !== otherName) {
    return oneName < otherName ? -1 : 1;
  }
  return one.name < other.name ? -1 : 1;
}

// A link is never listed: it can lead anywhere.
function isListed(dirent: fs.Dirent, dirReal: string, hostFolderReal: string): boolean {
  if (dirent.isDirectory()) {
    const name = dirent.name.toLowerCase();
    return (!REFUSED_FOLDERS.has(name) || name === GIT_FOLDER) && !isInside(path.join(dirReal, dirent.name), hostFolderReal);
  }
  return dirent.isFile() && !isRefusedName(dirent.name);
}

// What one session's chat names, and which files a phone may read for it. Never logs a path.
export class SessionFiles {
  private readonly recentDirs: string[] = [];
  private readonly givenRealKeys = new Set<string>();
  private readonly lookups = new PathLookups();

  constructor(public folder: string | undefined, private readonly hostFolder: string) {}

  async withFiles(messages: ChatMessage[]): Promise<ChatMessage[]> {
    const withFiles: ChatMessage[] = [];
    for (const message of messages) {
      if (message.kind === "toolResult") {
        withFiles.push(message);
        continue;
      }
      const files = await this.referencesOf(message);
      withFiles.push(files.length === 0 ? message : { ...message, files });
    }
    return withFiles;
  }

  async referencesOf(message: ChatMessage): Promise<FileReference[]> {
    const references: FileReference[] = [];
    const seenRealKeys = new Set<string>();
    for (const mention of mentionsOf(message)) {
      const resolved = await this.resolve(mention);
      if (resolved === undefined || references.length >= MAX_FILES_PER_MESSAGE) {
        continue;
      }
      const { filePath, found } = resolved;
      const realKey = pathKey(found.realPath);
      if (!found.isFile || seenRealKeys.has(realKey) || (await this.isRefused(filePath, found.realPath))) {
        continue;
      }
      seenRealKeys.add(realKey);
      this.givenRealKeys.add(realKey);
      const name = path.basename(filePath);
      references.push({ path: filePath, name, kind: await fileKindOf(found.realPath, found.sizeBytes), sizeBytes: found.sizeBytes });
    }
    return references;
  }

  // Throws notFound for anything a phone may not read, so it can't tell a missing file from a refused one.
  async servableFile(requestedPath: string): Promise<ServableFile> {
    if (!isLocalPath(requestedPath) || requestedPath.includes("\0")) {
      throw notFound();
    }
    const filePath = path.resolve(requestedPath);
    try {
      const realPath = await realPathOf(filePath);
      const stats = await fs.promises.stat(realPath);
      const isAllowed = this.givenRealKeys.has(pathKey(realPath)) || (await this.isInFolder(realPath));
      if (!stats.isFile() || !isAllowed || (await this.isRefused(filePath, realPath))) {
        throw notFound();
      }
      return { realPath, name: path.basename(realPath), sizeBytes: stats.size, device: stats.dev, inode: stats.ino };
    } catch {
      throw notFound();
    }
  }

  async list(requestedDir: string | undefined): Promise<FolderListing> {
    const { folder } = this;
    if (folder === undefined) {
      throw new PhoneError("notFound", "The session has no folder");
    }
    const folderReal = await realPathOf(folder).catch(() => undefined);
    if (folderReal === undefined) {
      throw new PhoneError("folderMissing", "The session's folder is gone");
    }
    const hostFolderReal = await realPathOrSame(this.hostFolder);
    const dir = requestedDir === undefined ? folder : path.resolve(requestedDir);
    const dirReal = isLocalPath(dir) && !dir.includes("\0") ? await realPathOf(dir).catch(() => undefined) : undefined;
    const isDirAllowed = dirReal !== undefined && isInside(dirReal, folderReal) && !isInside(dirReal, hostFolderReal);
    const foldersInside = isDirAllowed ? path.relative(folderReal, dirReal).split(path.sep).filter((name) => name !== "").map((name) => name.toLowerCase()) : [];
    const isRefusedDir = foldersInside.some((name) => REFUSED_FOLDERS.has(name) && name !== GIT_FOLDER);
    const isDir = dirReal !== undefined && (await fs.promises.stat(dirReal).then((stats) => stats.isDirectory(), () => false));
    if (!isDirAllowed || isRefusedDir || !isDir) {
      throw new PhoneError("notFound", "There is no such folder");
    }
    const parent = pathKey(dirReal) === pathKey(folderReal) ? null : path.dirname(dir);
    const hidesContent = foldersInside.some((name) => UNLISTED_CONTENT_FOLDERS.has(name));
    const dirents = hidesContent ? [] : await fs.promises.readdir(dirReal, { withFileTypes: true }).catch(() => []);
    const shown = dirents.filter((dirent) => isListed(dirent, dirReal, hostFolderReal)).sort(byFolderThenName);
    const entries: FolderEntry[] = [];
    for (const dirent of shown.slice(0, MAX_LISTED_ENTRIES)) {
      const entry = await this.entryOf(dir, dirReal, dirent);
      if (entry !== undefined) {
        entries.push(entry);
      }
    }
    return { folder, dir, parent, entries, isCut: shown.length > MAX_LISTED_ENTRIES };
  }

  private async entryOf(dir: string, dirReal: string, dirent: fs.Dirent): Promise<FolderEntry | undefined> {
    const stats = await fs.promises.lstat(path.join(dirReal, dirent.name)).catch(() => undefined);
    if (stats === undefined) {
      return undefined;
    }
    const entryPath = path.join(dir, dirent.name);
    const isFolder = dirent.isDirectory();
    const kind = isFolder ? "other" : await fileKindOf(path.join(dirReal, dirent.name), stats.size);
    return { name: dirent.name, path: entryPath, isFolder, sizeBytes: isFolder ? 0 : stats.size, modifiedAtMs: Math.round(stats.mtimeMs), kind };
  }

  private async resolve(mention: PathMention): Promise<{ filePath: string; found: FoundPath } | undefined> {
    const bases = mention.isAbsolute ? [undefined] : [this.folder, ...this.recentDirs].filter((base) => base !== undefined);
    for (const base of bases) {
      const filePath = base === undefined ? mention.path : path.resolve(base, mention.path);
      const found = await this.lookups.find(filePath);
      if (found !== undefined) {
        this.learnDir(found.isFolder ? filePath : path.dirname(filePath));
        return { filePath, found };
      }
    }
    return undefined;
  }

  private learnDir(dir: string): void {
    if (isRefusedPath(path.join(dir, "entry"))) {
      return;
    }
    const key = pathKey(dir);
    const index = this.recentDirs.findIndex((known) => pathKey(known) === key);
    if (index !== -1) {
      this.recentDirs.splice(index, 1);
    }
    this.recentDirs.unshift(dir);
    this.recentDirs.length = Math.min(this.recentDirs.length, MAX_RECENT_DIRS);
  }

  private async isInFolder(realPath: string): Promise<boolean> {
    if (this.folder === undefined) {
      return false;
    }
    const folderReal = await realPathOf(this.folder).catch(() => undefined);
    return folderReal !== undefined && isInside(realPath, folderReal);
  }

  private async isRefused(filePath: string, realPath: string): Promise<boolean> {
    return isRefusedPath(filePath) || isRefusedPath(realPath) || isInside(realPath, await realPathOrSame(this.hostFolder));
  }
}
