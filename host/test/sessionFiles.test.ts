import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatMessage } from "../src/phoneProtocol";
import {
  contentTypeOf,
  fileKindOf,
  isInside,
  isRefusedName,
  isRefusedPath,
  kindByName,
  mentionOf,
  mentionsInText,
  mentionsInToolInput,
  SessionFiles,
} from "../src/sessionFiles";

const isWindows = process.platform === "win32";

function assistant(text: string): ChatMessage {
  return { id: "1.0", atMs: null, kind: "assistant", text };
}

function toolCall(input: object): ChatMessage {
  return { id: "1.0", atMs: null, kind: "toolCall", callId: "c", name: "Read", summary: "", input: JSON.stringify(input, null, 2) };
}

function writeFile(file: string, content: string | Buffer = "x"): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

describe("mentions", () => {
  it("reads Windows, Git Bash and POSIX absolute paths in the host's own form", () => {
    expect(mentionOf("C:\\Code\\app\\a.png", "win32")).toEqual({ isAbsolute: true, path: "C:\\Code\\app\\a.png" });
    expect(mentionOf("C:/Code/app/a.png", "win32")).toEqual({ isAbsolute: true, path: "C:\\Code\\app\\a.png" });
    expect(mentionOf("/c/Code/app/a.png", "win32")).toEqual({ isAbsolute: true, path: "C:\\Code\\app\\a.png" });
    expect(mentionOf("/home/me/a.txt", "linux")).toEqual({ isAbsolute: true, path: "/home/me/a.txt" });
    expect(mentionOf("/home/me/a.txt", "win32")).toBeUndefined();
  });

  it("never names a network path, a stream, a URL or a home path", () => {
    for (const text of ["\\\\server\\share\\a.png", "//server/share/a.png", "C:\\a\\b.txt:hidden", "https://example.com/a.png", "~/a.png"]) {
      expect([text, mentionOf(text, "win32")]).toEqual([text, undefined]);
    }
    expect(mentionOf("//server/a.png", "linux")).toBeUndefined();
  });

  it("reads relative paths and bare names, without punctuation or a line number", () => {
    expect(mentionOf("./frames/a.png", "win32")).toEqual({ isAbsolute: false, path: "./frames/a.png" });
    expect(mentionOf("src\\app\\main.ts:47-56", "win32")).toEqual({ isAbsolute: false, path: "src\\app\\main.ts" });
    expect(mentionOf("a\\b\\c.ext", "linux")).toEqual({ isAbsolute: false, path: "a/b/c.ext" });
    expect(mentionOf("**variant_1.png**.", "win32")).toEqual({ isAbsolute: false, path: "variant_1.png" });
    expect(mentionOf("(variant_1.png)", "win32")).toEqual({ isAbsolute: false, path: "variant_1.png" });
    expect(mentionOf("photo(1).png", "win32")).toEqual({ isAbsolute: false, path: "photo(1).png" });
    expect(mentionOf("hello", "win32")).toBeUndefined();
    expect(mentionOf("src/app", "win32")).toBeUndefined();
  });

  it("finds paths in text, backticks and markdown links in order, once each", () => {
    const text = "Saved `D:\\My Projects\\shot one.png` and [the frame](./frames/a.png), see variant_1.png and again variant_1.png.";
    expect(mentionsInText(text, "win32").map(({ path: mentioned }) => mentioned)).toEqual([
      "D:\\My Projects\\shot one.png",
      "./frames/a.png",
      "variant_1.png",
    ]);
  });

  it("takes a tool's path fields, also from a cut input, and not from text inside a field", () => {
    const input = JSON.stringify({ file_path: "C:\\app\\a.ts", content: 'say "path": "C:\\other.ts"', notebook_path: "b.ipynb" }, null, 2);
    expect(mentionsInToolInput(input, "win32").map(({ path: mentioned }) => mentioned)).toEqual(["C:\\app\\a.ts", "b.ipynb"]);
    expect(mentionsInToolInput('{\n  "AbsolutePath": "C:\\\\app\\\\b.md",\n  "content": "cut off', "win32")).toEqual([{ isAbsolute: true, path: "C:\\app\\b.md" }]);
  });
});

describe("refused files", () => {
  it("refuses secrets by name, without case", () => {
    const refused = [".env", ".ENV.local", "server.pem", "a.key", "c.p12", "c.pfx", "k.jks", "a.keystore", "id_rsa", "id_ed25519.pub", "id_ecdsa", "putty.ppk"];
    const alsoRefused = [".npmrc", ".netrc", ".git-credentials", "credentials.json", "my-Secret.txt", "app-service-account-1.json", "google-services.json", ".credentials.json"];
    for (const name of [...refused, ...alsoRefused]) {
      expect([name, isRefusedName(name)]).toEqual([name, true]);
    }
    for (const name of ["env.ts", "keys.md", "readme.md", "service-account.md", "credential.ts"]) {
      expect([name, isRefusedName(name)]).toEqual([name, false]);
    }
  });

  it("refuses anything in a secret folder", () => {
    for (const folder of [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".overseer-mobile", ".git", ".SSH"]) {
      expect([folder, isRefusedPath(path.join("C:", "home", folder, "config"))]).toEqual([folder, true]);
    }
    expect(isRefusedPath(path.join("C:", "home", "app", "config"))).toBe(false);
  });
});

describe("paths", () => {
  it("knows what is inside a folder, without case on Windows", () => {
    expect(isInside("C:\\App\\src\\a.ts", "c:\\app", "win32")).toBe(true);
    expect(isInside("C:\\app", "C:\\app", "win32")).toBe(true);
    expect(isInside("C:\\apple\\a.ts", "C:\\app", "win32")).toBe(false);
    expect(isInside("C:\\app\\..\\b.ts", "C:\\app", "win32")).toBe(false);
    expect(isInside("C:\\app\\..b.ts", "C:\\app", "win32")).toBe(true);
    expect(isInside("D:\\app\\a.ts", "C:\\app", "win32")).toBe(false);
    expect(isInside("/App/a.ts", "/app", "linux")).toBe(false);
  });

  it("names kinds and content types", () => {
    expect([kindByName("a.PNG"), kindByName("a.md"), kindByName("a.zip"), kindByName("Makefile")]).toEqual(["image", "text", "other", undefined]);
    expect(contentTypeOf("a.png", "image")).toBe("image/png");
    expect(contentTypeOf("a.md", "text")).toBe("text/markdown; charset=utf-8");
    expect(contentTypeOf("a.html", "text")).toBe("text/plain; charset=utf-8");
    expect(contentTypeOf("a.zip", "other")).toBe("application/octet-stream");
  });
});

describe("a session's files", () => {
  let workDir: string;
  let folder: string;
  let elsewhere: string;
  let hostFolder: string;
  let files: SessionFiles;

  beforeEach(() => {
    workDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "overseer-files-")));
    folder = path.join(workDir, "project");
    elsewhere = path.join(workDir, "elsewhere");
    hostFolder = path.join(workDir, "host");
    [folder, elsewhere, hostFolder].forEach((dir) => fs.mkdirSync(dir));
    files = new SessionFiles(folder, hostFolder);
  });

  afterEach(() => fs.rmSync(workDir, { recursive: true, force: true }));

  it("tells text from other files that have no extension", async () => {
    const text = writeFile(path.join(folder, "LICENSE"), "MIT");
    const binary = writeFile(path.join(folder, "blob"), Buffer.from([1, 0, 2]));
    expect(await fileKindOf(text, 3)).toBe("text");
    expect(await fileKindOf(binary, 3)).toBe("other");
  });

  it("names files from tool inputs and text, resolves bare names through recent folders, and leaves out the rest", async () => {
    const shot = writeFile(path.join(elsewhere, "frames", "variant_1.png"), "png");
    writeFile(path.join(elsewhere, "frames", "variant_2.png"), "png2");
    writeFile(path.join(folder, "notes.md"), "# notes");
    writeFile(path.join(folder, ".env"), "KEY=1");
    writeFile(path.join(hostFolder, "phones.json"), "{}");
    const read = await files.withFiles([
      toolCall({ file_path: shot }),
      assistant(`Done: variant_2.png, notes.md, missing.png, .env, \`${path.join(hostFolder, "phones.json")}\` and ./notes.md`),
      { id: "3.0", atMs: null, kind: "user", text: "notes.md" },
    ]);
    expect(read[0]).toMatchObject({ files: [{ path: shot, name: "variant_1.png", kind: "image", sizeBytes: 3 }] });
    expect(read[1]).toMatchObject({
      files: [
        { path: path.join(elsewhere, "frames", "variant_2.png"), name: "variant_2.png", kind: "image", sizeBytes: 4 },
        { path: path.join(folder, "notes.md"), name: "notes.md", kind: "text", sizeBytes: 7 },
      ],
    });
    expect(read[2]).not.toHaveProperty("files");
  });

  it("names at most 12 files in a message", async () => {
    const names = Array.from({ length: 15 }, (_, index) => `file${index}.txt`);
    names.forEach((name) => writeFile(path.join(folder, name)));
    const [message] = await files.withFiles([assistant(names.join(" "))]);
    expect(message).toMatchObject({ files: names.slice(0, 12).map((name) => ({ name })) });
  });

  it("serves files in the folder and files it named elsewhere, and nothing else", async () => {
    const inFolder = writeFile(path.join(folder, "src", "a.ts"));
    const named = writeFile(path.join(elsewhere, "shot.png"));
    const unnamed = writeFile(path.join(elsewhere, "other.png"));
    const refused = writeFile(path.join(folder, "server.pem"));
    const refusedNamed = writeFile(path.join(elsewhere, "id_rsa"));
    await expect(files.servableFile(named)).rejects.toMatchObject({ code: "notFound" });
    await files.withFiles([assistant(`${named} ${refusedNamed}`)]);
    expect((await files.servableFile(inFolder)).sizeBytes).toBe(1);
    expect((await files.servableFile(isWindows ? named.toUpperCase() : named)).name).toBe("shot.png");
    const refusedPaths = [unnamed, refused, refusedNamed, path.join(folder, "src"), path.join(folder, "..", "elsewhere", "other.png"), "relative.png", `\\\\server\\share\\a.png`];
    for (const requested of refusedPaths) {
      await expect(files.servableFile(requested), requested).rejects.toMatchObject({ code: "notFound" });
    }
  });

  it("refuses a file that a link inside the folder leads out to", async () => {
    writeFile(path.join(elsewhere, "outside.txt"), "outside");
    fs.symlinkSync(elsewhere, path.join(folder, "link"), "junction");
    await expect(files.servableFile(path.join(folder, "link", "outside.txt"))).rejects.toMatchObject({ code: "notFound" });
    const listing = await files.list(undefined);
    expect(listing.entries.map(({ name }) => name)).toEqual([]);
    await expect(files.list(path.join(folder, "link"))).rejects.toMatchObject({ code: "notFound" });
  });

  it("lists folders first, then files, by name without case, and leaves out what it must", async () => {
    ["b-dir", "A-dir", ".git", "node_modules", ".ssh"].forEach((name) => fs.mkdirSync(path.join(folder, name)));
    writeFile(path.join(folder, ".git", "config"));
    writeFile(path.join(folder, "node_modules", "x", "index.js"));
    ["b.txt", "A.png", ".gitignore", ".env", "id_rsa"].forEach((name) => writeFile(path.join(folder, name), "abc"));
    const listing = await files.list(undefined);
    expect(listing).toMatchObject({ folder, dir: folder, parent: null, isCut: false });
    expect(listing.entries.map(({ name }) => name)).toEqual([".git", "A-dir", "b-dir", "node_modules", ".gitignore", "A.png", "b.txt"]);
    expect(listing.entries[0]).toMatchObject({ path: path.join(folder, ".git"), isFolder: true, sizeBytes: 0, kind: "other" });
    expect(listing.entries[4]).toMatchObject({ isFolder: false, sizeBytes: 3, kind: "text" });
    expect(listing.entries[5].modifiedAtMs).toBeGreaterThan(0);
    const inner = await files.list(path.join(folder, "A-dir"));
    expect(inner).toMatchObject({ dir: path.join(folder, "A-dir"), parent: folder, entries: [] });
    expect((await files.list(path.join(folder, ".git"))).entries).toEqual([]);
    expect((await files.list(path.join(folder, "node_modules"))).entries).toEqual([]);
    for (const dir of [path.join(folder, ".ssh"), elsewhere, path.join(folder, "b.txt"), path.join(folder, "gone")]) {
      await expect(files.list(dir), dir).rejects.toMatchObject({ code: "notFound" });
    }
  });

  it("cuts a long listing", async () => {
    for (let index = 0; index < 2_001; index += 1) {
      fs.writeFileSync(path.join(folder, `f${String(index).padStart(4, "0")}.txt`), "");
    }
    const listing = await files.list(undefined);
    expect([listing.entries.length, listing.isCut, listing.entries.at(-1)?.name]).toEqual([2_000, true, "f1999.txt"]);
  });

  it("answers notFound without a folder and folderMissing once it is gone", async () => {
    await expect(new SessionFiles(undefined, hostFolder).list(undefined)).rejects.toMatchObject({ code: "notFound" });
    fs.rmSync(folder, { recursive: true });
    await expect(files.list(undefined)).rejects.toMatchObject({ code: "folderMissing" });
  });
});

describe.runIf(!isWindows)("on POSIX", () => {
  it("refuses a symbolic link to a file outside", async () => {
    const workDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "overseer-files-")));
    const folder = path.join(workDir, "project");
    fs.mkdirSync(folder);
    writeFile(path.join(workDir, "outside.txt"));
    fs.symlinkSync(path.join(workDir, "outside.txt"), path.join(folder, "inside.txt"));
    await expect(new SessionFiles(folder, path.join(workDir, "host")).servableFile(path.join(folder, "inside.txt"))).rejects.toMatchObject({ code: "notFound" });
    fs.rmSync(workDir, { recursive: true, force: true });
  });
});
