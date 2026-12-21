import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findProjectFolders } from "../src/projectFolders";
import { pathWithoutLinks, SessionFiles } from "../src/sessionFiles";

const ROOT = path.resolve(path.sep, "links");

function inRoot(...names: string[]): string {
  return path.join(ROOT, ...names);
}

// Making a real link to a network folder needs administrator rights on Windows.
function pretendLinks(targetByLink: Record<string, string>): { checkedPaths: string[] } {
  const checkedPaths: string[] = [];
  vi.spyOn(fs.promises, "lstat").mockImplementation((async (checked: string) => {
    checkedPaths.push(checked);
    return { isSymbolicLink: () => checked in targetByLink };
  }) as never);
  vi.spyOn(fs.promises, "readlink").mockImplementation((async (link: string) => targetByLink[link]) as never);
  return { checkedPaths };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("links on the way to a file", () => {
  it.runIf(process.platform === "win32")("never touches a network folder that a file, a folder or a second link leads to", async () => {
    const share = "\\\\server\\share";
    const { checkedPaths } = pretendLinks({
      [inRoot("a.png")]: path.join(share, "a.png"),
      [inRoot("docs")]: share,
      [inRoot("chained.png")]: "a.png",
      [inRoot("device")]: "\\\\?\\UNC\\server\\share",
    });
    for (const linked of [inRoot("a.png"), inRoot("docs", "b.png"), inRoot("chained.png"), inRoot("device", "c.png")]) {
      await expect(pathWithoutLinks(linked), linked).rejects.toThrow(/network folder/);
    }
    expect(checkedPaths.filter((checked) => checked.startsWith("\\\\"))).toEqual([]);
  });

  it("follows relative and absolute local links, and gives up on a loop", async () => {
    pretendLinks({ [inRoot("a")]: "b", [inRoot("b")]: inRoot("c"), [inRoot("loop")]: inRoot("loop") });
    expect(await pathWithoutLinks(inRoot("a", "x.png"))).toBe(inRoot("c", "x.png"));
    await expect(pathWithoutLinks(inRoot("loop"))).rejects.toThrow(/too many links/);
  });

  it.runIf(process.platform === "win32")("are checked for every way a phone reaches a file", async () => {
    const workDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "overseer-links-")));
    try {
      const docs = path.join(workDir, "docs");
      const linked = path.join(docs, "a.png");
      fs.mkdirSync(docs);
      fs.writeFileSync(linked, "x");
      const files = new SessionFiles(workDir, path.join(workDir, "host"));
      expect((await files.servableFile(linked)).name).toBe("a.png");
      pretendLinks({ [docs]: "\\\\server\\share" });
      await expect(files.servableFile(linked)).rejects.toMatchObject({ code: "notFound" });
      await expect(files.list(docs)).rejects.toMatchObject({ code: "notFound" });
      const [message] = await files.withFiles([{ id: "1.0", atMs: null, kind: "assistant", text: `see ${linked} and docs/a.png` }]);
      expect(message).not.toHaveProperty("files");
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("never follows a repository's .git", async () => {
    const mainFolder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "overseer-links-")));
    try {
      const gitDir = path.join(mainFolder, "Apps", "shop", ".git");
      fs.mkdirSync(path.dirname(gitDir), { recursive: true });
      fs.symlinkSync(path.join(mainFolder, "gone"), gitDir, "junction");
      expect((await findProjectFolders([mainFolder])).projects).toEqual([path.join(mainFolder, "Apps", "shop")]);
    } finally {
      fs.rmSync(mainFolder, { recursive: true, force: true });
    }
  });

  it("still finds a file through a real link", async () => {
    const workDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "overseer-links-")));
    try {
      const real = path.join(workDir, "real");
      fs.mkdirSync(real);
      fs.writeFileSync(path.join(real, "a.png"), "x");
      fs.symlinkSync(real, path.join(workDir, "link"), "junction");
      const text = `see ${path.join(workDir, "link", "a.png")}`;
      const [message] = await new SessionFiles(real, path.join(workDir, "host")).withFiles([{ id: "1.0", atMs: null, kind: "assistant", text }]);
      expect(message).toMatchObject({ files: [{ name: "a.png" }] });
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
