import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import { ChatMessage, FileKind, FileReference, FolderEntry, FolderListing, PhoneError } from "./phoneProtocol";
import { isLocalPath } from "./projectFolders";

export const MAX_FILES_PER_MESSAGE = 12;
// Enough for a page of messages that name files, small enough that a page never waits long on the disk.
export const MAX_LOOKUPS_PER_BATCH = 500;
const MAX_RECENT_DIRS = 50;
// A folder with more names is looked into one name at a time instead.
const MAX_NAMES_PER_READ_FOLDER = 10_000;
// Lookups one message may spend on folders other than the session's, for paths such as a/b.png.
const MAX_FOLDER_TRIES_PER_MESSAGE = 60;
const MAX_DIR_SIGHTINGS = 2_000;
const MAX_MENTIONS_PER_MESSAGE = 40;
// No path a chat names is longer, and a longer word would only cost time.
const MAX_WORD_CHARS = 1_000;
const MAX_LINE_SUFFIX_CHARS = 24;
const MAX_LISTED_ENTRIES = 2_000;
const TEXT_SNIFF_BYTES = 8 * 1024;
const MAX_SNIFFED_TEXT_BYTES = 1024 * 1024;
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
  /\.env$/i,
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx|tfstate)$/i,
  /\.tfstate\./i,
  /^id_(rsa|ed25519|ecdsa)/i,
  /^\.(npmrc|netrc|git-credentials|envrc|pypirc|pgpass)$/i,
  /^(\.claude\.json|auth\.json|hosts\.yml|known_hosts|authorized_keys)$/i,
  /service-account.*\.json$/i,
  /^google-services\.json$/i,
  /^\.credentials\.json$/i,
];
// Refused unless the file is source code, such as SecretStore.kt or CredentialsProvider.java.
const REFUSED_NAMES_EXCEPT_SOURCE = [/^credentials/i, /secret/i];
const SOURCE_CODE_EXTENSIONS = new Set(["kt", "java", "ts", "tsx", "js", "jsx", "py", "rs", "go", "cs", "cpp", "c", "h", "swift", "rb", "php", "dart", "gd"]);
const GIT_FOLDER = ".git";
const REFUSED_FOLDERS = new Set([
  ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".overseer-mobile", GIT_FOLDER, "secrets", ".secrets", "gcloud", ".password-store",
]);
const UNLISTED_CONTENT_FOLDERS = new Set([GIT_FOLDER, "node_modules"]);
const TOOL_PATH_FIELD = /(?<!\\)"(?:file_path|path|notebook_path|AbsolutePath)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
const SPAN_OR_WORD = /`([^`\n]+)`|([^\s`"'<>|]+)/g;
const MARKDOWN_LINK_START = "](";
const LEADING_MARKS = new Set([..."*_~(\"'[<"]);
const TRAILING_MARKS = new Set([..."*_~\"']>.,;:!?"]);
const LINE_SUFFIX_CHARACTER = /[0-9:-]/;
const LINE_SUFFIX = /(?<=[^:]):\d+(?:[-:]\d+)*$/;
const EXTENSION = /^(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,10}$/;
const BARE_NAME = /^[\w@+-][\w.@+()-]*$/;
const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;
const GIT_BASH_ABSOLUTE = /^\/([A-Za-z])(?:\/(.*))?$/;

const MAX_LINKS_FOLLOWED = 40;

const nativeRealPath = promisify(fs.realpath.native);

export type PathMention = { isAbsolute: boolean; path: string };

interface FoundPath {
  realPath: string;
  isFile: boolean;
  isFolder: boolean;
  sizeBytes: number;
  modifiedAtMs: number;
}

export interface ServableFile {
  realPath: string;
  name: string;
  device: bigint;
  inode: bigint;
}

// A message's place in its transcript: the end of its line, then its place in that line.
interface TranscriptPosition {
  endOffsetBytes: number;
  index: number;
}

interface DirSighting {
  key: string;
  dir: string;
  position: TranscriptPosition;
}

interface FoundReference extends FileReference {
  realKey: string;
}

interface MessagePlan {
  message: ChatMessage;
  position: TranscriptPosition;
  mentions: PathMention[];
  foundByMentionIndex: Map<number, FoundReference>;
  // Found in the session's folder, file or not, so no other folder is tried.
  settledMentionIndexes: Set<number>;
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

// On Windows a colon after the drive names a stream of the file, such as its ::$DATA.
export function hasStreamColon(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" && filePath.slice(2).includes(":");
}

export function isRefusedName(name: string): boolean {
  const isSourceCode = SOURCE_CODE_EXTENSIONS.has(extensionOf(name));
  return REFUSED_NAMES.some((pattern) => pattern.test(name)) || (!isSourceCode && REFUSED_NAMES_EXCEPT_SOURCE.some((pattern) => pattern.test(name)));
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

function hasExtension(text: string): boolean {
  const dotIndex = text.lastIndexOf(".");
  return dotIndex !== -1 && EXTENSION.test(text.slice(dotIndex + 1));
}

// A closing bracket stays while the name opens one, as in photo(1).png.
function endWithoutMarks(word: string, start: number, end: number, brackets: { opened: number; closed: number }): number {
  let markedEnd = end;
  while (markedEnd > start) {
    const last = word[markedEnd - 1];
    if (TRAILING_MARKS.has(last)) {
      markedEnd -= 1;
    } else if (last === ")" && brackets.closed > brackets.opened) {
      brackets.closed -= 1;
      markedEnd -= 1;
    } else {
      break;
    }
  }
  return markedEnd;
}

function endWithoutLineNumber(word: string, start: number, end: number): number {
  let suffixStart = end;
  while (suffixStart > start && end - suffixStart < MAX_LINE_SUFFIX_CHARS && LINE_SUFFIX_CHARACTER.test(word[suffixStart - 1])) {
    suffixStart -= 1;
  }
  const tail = word.slice(Math.max(start, suffixStart - 1), end);
  const lineNumber = LINE_SUFFIX.exec(tail);
  return lineNumber === null ? end : end - (tail.length - lineNumber.index);
}

// Markdown marks, quotes, sentence punctuation and a :line suffix around a path, each looked at once.
function withoutDecoration(word: string): string {
  let start = 0;
  while (start < word.length && LEADING_MARKS.has(word[start])) {
    start += 1;
  }
  const brackets = { opened: 0, closed: 0 };
  for (let index = start; index < word.length; index += 1) {
    brackets.opened += word[index] === "(" ? 1 : 0;
    brackets.closed += word[index] === ")" ? 1 : 0;
  }
  let end = endWithoutMarks(word, start, word.length, brackets);
  end = endWithoutLineNumber(word, start, end);
  end = endWithoutMarks(word, start, end, brackets);
  return word.slice(start, end);
}

// A markdown link's target, [label](target), without its #anchor.
function linkTargetOf(word: string): string {
  const linkStart = word.lastIndexOf(MARKDOWN_LINK_START);
  if (linkStart === -1) {
    return word;
  }
  const target = word.slice(linkStart + MARKDOWN_LINK_START.length);
  const anchorIndex = target.indexOf("#");
  return anchorIndex === -1 ? target : target.slice(0, anchorIndex);
}

function absoluteMention(filePath: string, platform: NodeJS.Platform): PathMention | undefined {
  return hasStreamColon(filePath, platform) ? undefined : { isAbsolute: true, path: filePath };
}

// What a piece of text names, in the host's own path form. isExact: a tool's own field, taken as it is.
export function mentionOf(raw: string, platform: NodeJS.Platform = process.platform, isExact = false): PathMention | undefined {
  if (raw.length > MAX_WORD_CHARS) {
    return undefined;
  }
  const text = isExact ? raw.trim() : withoutDecoration(linkTargetOf(raw.trim()));
  if (text === "" || text.includes("\0") || text.includes("://") || text.startsWith("~")) {
    return undefined;
  }
  if (platform === "win32") {
    if (WINDOWS_ABSOLUTE.test(text)) {
      return absoluteMention(path.win32.normalize(text), platform);
    }
    const gitBash = GIT_BASH_ABSOLUTE.exec(text);
    if (gitBash !== null) {
      const [, drive, rest = ""] = gitBash;
      return absoluteMention(path.win32.normalize(`${drive.toUpperCase()}:\\${rest}`), platform);
    }
    if (/^[\\/]/.test(text) || text.includes(":")) {
      return undefined;
    }
  } else if (text.startsWith("/")) {
    return text.startsWith("//") ? undefined : { isAbsolute: true, path: path.posix.normalize(text) };
  }
  const relative = platform === "win32" ? text : text.replace(/\\/g, "/");
  const hasSeparator = /[\\/]/.test(relative);
  const isPathLike = /^\.{1,2}[\\/]/.test(relative) || (hasSeparator && hasExtension(relative));
  const isBareName = !hasSeparator && BARE_NAME.test(relative) && hasExtension(relative);
  return isExact || isPathLike || isBareName ? { isAbsolute: false, path: relative } : undefined;
}

// Each path once, in the order of first mention, and no more than a message can use.
class MentionList {
  private readonly mentionByPath = new Map<string, PathMention>();

  get isFull(): boolean {
    return this.mentionByPath.size >= MAX_MENTIONS_PER_MESSAGE;
  }

  add(mention: PathMention | undefined): void {
    if (mention !== undefined && !this.isFull && !this.mentionByPath.has(mention.path)) {
      this.mentionByPath.set(mention.path, mention);
    }
  }

  get mentions(): PathMention[] {
    return [...this.mentionByPath.values()];
  }
}

export function mentionsInText(text: string, platform: NodeJS.Platform = process.platform): PathMention[] {
  const list = new MentionList();
  for (const [, span, word] of text.matchAll(SPAN_OR_WORD)) {
    if (list.isFull) {
      break;
    }
    if (span === undefined) {
      list.add(mentionOf(word, platform));
    } else if (span.length <= MAX_WORD_CHARS) {
      // A span can be a command that names a file, but the words of an absolute path with spaces name nothing.
      const whole = mentionOf(span, platform);
      list.add(whole);
      if (whole?.isAbsolute !== true) {
        span.split(/\s+/).forEach((spanWord) => list.add(mentionOf(spanWord, platform)));
      }
    }
  }
  return list.mentions;
}

export function mentionsInToolInput(input: string, platform: NodeJS.Platform = process.platform): PathMention[] {
  const values = [...input.matchAll(TOOL_PATH_FIELD)].map(([, encoded]) => {
    try {
      return JSON.parse(`"${encoded}"`) as string;
    } catch {
      return "";
    }
  });
  const list = new MentionList();
  values.forEach((value) => list.add(mentionOf(value, platform, true)));
  return list.mentions;
}

function mentionsOf(message: ChatMessage): PathMention[] {
  if (message.kind === "assistant") {
    return mentionsInText(message.text);
  }
  return message.kind === "toolCall" ? mentionsInToolInput(message.input) : [];
}

function positionOf({ id }: ChatMessage): TranscriptPosition {
  const [endOffsetBytes = 0, index = 0] = id.split(".").map(Number);
  return { endOffsetBytes, index };
}

function comparePositions(one: TranscriptPosition, other: TranscriptPosition): number {
  return one.endOffsetBytes - other.endOffsetBytes || one.index - other.index;
}

// Follows links one at a time, so a link to a network folder is refused before Windows contacts its server.
export async function pathWithoutLinks(filePath: string, resolvedByKey = new Map<string, string>(), links = { left: MAX_LINKS_FOLLOWED }): Promise<string> {
  if (!isLocalPath(filePath)) {
    throw new Error("The path leads to a network folder");
  }
  const parent = path.dirname(filePath);
  if (parent === filePath) {
    return filePath;
  }
  const key = pathKey(filePath);
  const known = resolvedByKey.get(key);
  if (known !== undefined) {
    return known;
  }
  const realParent = await pathWithoutLinks(parent, resolvedByKey, links);
  let resolved = path.join(realParent, path.basename(filePath));
  if ((await fs.promises.lstat(resolved)).isSymbolicLink()) {
    links.left -= 1;
    if (links.left < 0) {
      throw new Error("The path has too many links");
    }
    const target = path.resolve(realParent, await fs.promises.readlink(resolved));
    resolved = await pathWithoutLinks(target, resolvedByKey, links);
  }
  resolvedByKey.set(key, resolved);
  return resolved;
}

async function realPathOf(filePath: string, resolvedByKey?: Map<string, string>): Promise<string> {
  return nativeRealPath(await pathWithoutLinks(path.resolve(filePath), resolvedByKey));
}

// One batch of messages looks a path up once, and at most MAX_LOOKUPS_PER_BATCH paths. The next batch looks again, so it sees new files.
// A folder's names are read once, so a bare name that isn't there costs nothing more. What is already known stays usable once the lookups run out.
class BatchLookups {
  private readonly foundByKey = new Map<string, FoundPath | undefined>();
  private readonly namesByFolderKey = new Map<string, Map<string, string> | undefined>();
  private readonly resolvedByKey = new Map<string, string>();
  private lookupsLeft = MAX_LOOKUPS_PER_BATCH;

  async find(filePath: string): Promise<FoundPath | undefined> {
    const key = pathKey(filePath);
    if (this.foundByKey.has(key)) {
      return this.foundByKey.get(key);
    }
    if (!this.take()) {
      return undefined;
    }
    const found = await lookUp(filePath, this.resolvedByKey);
    this.foundByKey.set(key, found);
    return found;
  }

  // The on-disk name for each name key, or undefined when the folder can't be read whole.
  async namesIn(folder: string): Promise<Map<string, string> | undefined> {
    const key = pathKey(folder);
    if (this.namesByFolderKey.has(key)) {
      return this.namesByFolderKey.get(key);
    }
    if (!this.take()) {
      return undefined;
    }
    const names = await pathWithoutLinks(folder, this.resolvedByKey)
      .then((realFolder) => fs.promises.readdir(realFolder))
      .catch(() => undefined);
    const isReadable = names !== undefined && names.length <= MAX_NAMES_PER_READ_FOLDER;
    const nameByKey = isReadable ? new Map(names.map((name) => [pathKey(name), name])) : undefined;
    this.namesByFolderKey.set(key, nameByKey);
    return nameByKey;
  }

  private take(): boolean {
    if (this.lookupsLeft <= 0) {
      return false;
    }
    this.lookupsLeft -= 1;
    return true;
  }
}

async function lookUp(filePath: string, resolvedByKey: Map<string, string>): Promise<FoundPath | undefined> {
  if (!isLocalPath(filePath) || hasStreamColon(filePath)) {
    return undefined;
  }
  try {
    const realPath = await realPathOf(filePath, resolvedByKey);
    const stats = await fs.promises.stat(realPath);
    return { realPath, isFile: stats.isFile(), isFolder: stats.isDirectory(), sizeBytes: stats.size, modifiedAtMs: Math.floor(stats.mtimeMs) };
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

function uniqueFoundBefore(plan: MessagePlan, mentionIndex: number): number {
  const realKeys = new Set<string>();
  plan.foundByMentionIndex.forEach(({ realKey }, index) => {
    if (index < mentionIndex) {
      realKeys.add(realKey);
    }
  });
  return realKeys.size;
}

// What one session's chat names, and which files a phone may read for it. Never logs a path.
export class SessionFiles {
  // Oldest first. Loading an older page adds older sightings, which never outrank the ones a newer message already used.
  private readonly dirSightings: DirSighting[] = [];
  private readonly givenRealKeys = new Set<string>();

  private transcriptTag: string | undefined;

  constructor(public folder: string | undefined, private readonly hostFolder: string) {}

  // The newest messages get the lookups first. Each pass teaches folders to the next: absolute paths, then the session's folder, then the folders named.
  // Positions belong to one transcript file, so a replaced one starts without folders. What a phone was given stays given.
  async withFiles(messages: ChatMessage[], transcriptTag?: string): Promise<ChatMessage[]> {
    if (transcriptTag !== undefined && this.transcriptTag !== undefined && transcriptTag !== this.transcriptTag) {
      this.dirSightings.length = 0;
    }
    this.transcriptTag = transcriptTag ?? this.transcriptTag;
    const lookups = new BatchLookups();
    const plans: MessagePlan[] = messages.map((message) => ({
      message,
      position: positionOf(message),
      mentions: message.kind === "toolResult" ? [] : mentionsOf(message),
      foundByMentionIndex: new Map(),
      settledMentionIndexes: new Set(),
    }));
    const newestFirst = [...plans].reverse();
    for (const plan of newestFirst) {
      await this.resolveAbsolute(plan, lookups);
    }
    for (const plan of newestFirst) {
      await this.resolveInSessionFolder(plan, lookups);
    }
    for (const plan of newestFirst) {
      await this.resolveInKnownFolders(plan, lookups);
    }
    return plans.map((plan) => this.withReferences(plan));
  }

  // Throws notFound for anything a phone may not read, so it can't tell a missing file from a refused one.
  async servableFile(requestedPath: string): Promise<ServableFile> {
    if (!isLocalPath(requestedPath) || requestedPath.includes("\0") || hasStreamColon(requestedPath)) {
      throw notFound();
    }
    const filePath = path.resolve(requestedPath);
    try {
      const realPath = await realPathOf(filePath);
      const stats = await fs.promises.stat(realPath, { bigint: true });
      const isAllowed = this.givenRealKeys.has(pathKey(realPath)) || (await this.isInFolder(realPath));
      if (!stats.isFile() || !isAllowed || hasStreamColon(realPath) || (await this.isRefused(filePath, realPath))) {
        throw notFound();
      }
      return { realPath, name: path.basename(realPath), device: stats.dev, inode: stats.ino };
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
    const isFolderRefused = isRefusedPath(path.join(folderReal, "entry")) || isInside(folderReal, hostFolderReal);
    const dir = requestedDir === undefined ? folder : path.resolve(requestedDir);
    const isDirNamed = isLocalPath(dir) && !dir.includes("\0") && !hasStreamColon(dir) && !isFolderRefused;
    const dirReal = isDirNamed ? await realPathOf(dir).catch(() => undefined) : undefined;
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
    return { name: dirent.name, path: entryPath, isFolder, sizeBytes: isFolder ? 0 : stats.size, modifiedAtMs: Math.floor(stats.mtimeMs), kind };
  }

  private async resolveAbsolute(plan: MessagePlan, lookups: BatchLookups): Promise<void> {
    for (const [mentionIndex, mention] of plan.mentions.entries()) {
      if (uniqueFoundBefore(plan, plan.mentions.length) >= MAX_FILES_PER_MESSAGE) {
        return;
      }
      if (!mention.isAbsolute) {
        continue;
      }
      const found = await lookups.find(mention.path);
      if (found !== undefined) {
        this.learnDir(found.isFolder ? mention.path : path.dirname(mention.path), plan.position);
        await this.keepReference(plan, mentionIndex, mention.path, found);
      }
    }
  }

  // Only the session's folder teaches folders here, so what a page learns doesn't depend on which page was read first.
  private async resolveInSessionFolder(plan: MessagePlan, lookups: BatchLookups): Promise<void> {
    if (this.folder === undefined) {
      return;
    }
    for (const [mentionIndex, mention] of plan.mentions.entries()) {
      if (uniqueFoundBefore(plan, mentionIndex) >= MAX_FILES_PER_MESSAGE) {
        return;
      }
      if (mention.isAbsolute) {
        continue;
      }
      const resolved = await this.findIn(this.folder, mention, lookups);
      if (resolved !== undefined) {
        plan.settledMentionIndexes.add(mentionIndex);
        this.learnDir(resolved.found.isFolder ? resolved.filePath : path.dirname(resolved.filePath), plan.position);
        await this.keepReference(plan, mentionIndex, resolved.filePath, resolved.found);
      }
    }
  }

  // The first folder that has it wins, newest named first, before this message.
  private async resolveInKnownFolders(plan: MessagePlan, lookups: BatchLookups): Promise<void> {
    const unsettled = [...plan.mentions.entries()].filter(([index, mention]) => !mention.isAbsolute && !plan.settledMentionIndexes.has(index));
    if (unsettled.length === 0) {
      return;
    }
    const sessionFolderKey = this.folder === undefined ? undefined : pathKey(this.folder);
    const bases = this.dirsUpTo(plan.position).filter((base) => pathKey(base) !== sessionFolderKey);
    const folderTries = { left: MAX_FOLDER_TRIES_PER_MESSAGE };
    for (const [mentionIndex, mention] of unsettled) {
      if (uniqueFoundBefore(plan, mentionIndex) >= MAX_FILES_PER_MESSAGE) {
        return;
      }
      for (const base of bases) {
        const resolved = await this.findIn(base, mention, lookups, folderTries);
        if (resolved !== undefined) {
          await this.keepReference(plan, mentionIndex, resolved.filePath, resolved.found);
          break;
        }
      }
    }
  }

  // A bare name is matched against the folder's names, so a word such as Node.js that names nothing costs no lookup.
  private async findIn(
    base: string,
    mention: PathMention,
    lookups: BatchLookups,
    folderTries?: { left: number },
  ): Promise<{ filePath: string; found: FoundPath } | undefined> {
    const isBareName = !/[\\/]/.test(mention.path);
    const names = isBareName ? await lookups.namesIn(base) : undefined;
    if (names !== undefined) {
      const onDiskName = names.get(pathKey(mention.path));
      if (onDiskName === undefined) {
        return undefined;
      }
      const filePath = path.join(base, onDiskName);
      const found = await lookups.find(filePath);
      return found === undefined ? undefined : { filePath, found };
    }
    if (folderTries !== undefined) {
      if (folderTries.left <= 0) {
        return undefined;
      }
      folderTries.left -= 1;
    }
    const filePath = path.resolve(base, mention.path);
    const found = await lookups.find(filePath);
    return found === undefined ? undefined : { filePath, found };
  }

  private async keepReference(plan: MessagePlan, mentionIndex: number, filePath: string, found: FoundPath): Promise<void> {
    if (!found.isFile || hasStreamColon(found.realPath) || (await this.isRefused(filePath, found.realPath))) {
      return;
    }
    const kind = await fileKindOf(found.realPath, found.sizeBytes);
    const { sizeBytes, modifiedAtMs } = found;
    plan.foundByMentionIndex.set(mentionIndex, { path: filePath, name: path.basename(filePath), kind, sizeBytes, modifiedAtMs, realKey: pathKey(found.realPath) });
  }

  private withReferences(plan: MessagePlan): ChatMessage {
    const { message } = plan;
    if (message.kind === "toolResult") {
      return message;
    }
    const files: FileReference[] = [];
    const realKeys = new Set<string>();
    const inMentionOrder = [...plan.foundByMentionIndex.entries()].sort(([one], [other]) => one - other);
    for (const [, { realKey, ...reference }] of inMentionOrder) {
      if (!realKeys.has(realKey) && files.length < MAX_FILES_PER_MESSAGE) {
        realKeys.add(realKey);
        this.givenRealKeys.add(realKey);
        files.push(reference);
      }
    }
    return files.length === 0 ? message : { ...message, files };
  }

  // Newest first, each folder once, from what the transcript named up to this message.
  private dirsUpTo(position: TranscriptPosition): string[] {
    const dirs: string[] = [];
    const seenKeys = new Set<string>();
    for (let index = this.dirSightings.length - 1; index >= 0 && dirs.length < MAX_RECENT_DIRS; index -= 1) {
      const { key, dir, position: seenAt } = this.dirSightings[index];
      if (comparePositions(seenAt, position) <= 0 && !seenKeys.has(key)) {
        seenKeys.add(key);
        dirs.push(dir);
      }
    }
    return dirs;
  }

  private learnDir(dir: string, position: TranscriptPosition): void {
    if (isRefusedPath(path.join(dir, "entry"))) {
      return;
    }
    const key = pathKey(dir);
    let insertAt = this.dirSightings.length;
    while (insertAt > 0 && comparePositions(this.dirSightings[insertAt - 1].position, position) > 0) {
      insertAt -= 1;
    }
    const isKnown = this.dirSightings.some((sighting) => sighting.key === key && comparePositions(sighting.position, position) === 0);
    const isTooOld = insertAt === 0 && this.dirSightings.length >= MAX_DIR_SIGHTINGS;
    if (isKnown || isTooOld) {
      return;
    }
    this.dirSightings.splice(insertAt, 0, { key, dir, position });
    if (this.dirSightings.length > MAX_DIR_SIGHTINGS) {
      this.dirSightings.shift();
    }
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
