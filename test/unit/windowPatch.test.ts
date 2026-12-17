import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPT_URL = pathToFileURL(path.resolve(__dirname, "../../scripts/window-patch/windowPatch.mjs")).href;
const HTML_KEY = "vs/code/electron-browser/workbench/workbench.html";
const ORIGINAL_HTML = `<html>
	<head>
		<link rel="stylesheet" href="../../../workbench/workbench.desktop.main.css">
	</head>
</html>
`;

const checksum = (content: string) => crypto.createHash("sha256").update(content).digest("base64").replace(/=+$/, "");

let runCommand: (command: string, options: { installRoot: string; settingsPath: string; assetFiles: string[] }) => string;
let tempDir: string;
let installRoot: string;
let options: { installRoot: string; settingsPath: string; assetFiles: string[] };

function installVersion(versionFolder: string, version: string, html = ORIGINAL_HTML, storedChecksum = checksum(html)) {
  const appDir = path.join(installRoot, versionFolder, "resources", "app");
  fs.mkdirSync(path.dirname(path.join(appDir, "out", HTML_KEY)), { recursive: true });
  fs.mkdirSync(path.join(installRoot, "bin"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "out", HTML_KEY), html);
  fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(appDir, "product.json"), JSON.stringify({ checksums: { [HTML_KEY]: storedChecksum } }, null, "\t"));
  fs.writeFileSync(path.join(installRoot, "bin", "code.cmd"), `"%~dp0..\\Code.exe" "%~dp0..\\${versionFolder}\\resources\\app\\out\\cli.js" %*`);
  return appDir;
}

function fileContents(directory: string): Record<string, string> {
  const files = fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return Object.fromEntries(files.map((entry) => {
    const filePath = path.join(entry.parentPath, entry.name);
    return [path.relative(directory, filePath), fs.readFileSync(filePath, "utf8")];
  }));
}

beforeAll(async () => {
  ({ runCommand } = await import(SCRIPT_URL));
});

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-window-patch-"));
  installRoot = path.join(tempDir, "vscode");
  const stylesheet = path.join(tempDir, "comic.css");
  fs.writeFileSync(stylesheet, "/* first */");
  options = { installRoot, settingsPath: path.join(tempDir, "config", "window-patch.json"), assetFiles: [stylesheet] };
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("window patch", () => {
  it("links the stylesheet and keeps VS Code's checksum true", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    runCommand("--enable", options);

    const html = fs.readFileSync(path.join(appDir, "out", HTML_KEY), "utf8");
    expect(html).toContain('href="./overseer-comic/comic.css"');
    expect(JSON.parse(fs.readFileSync(path.join(appDir, "product.json"), "utf8")).checksums[HTML_KEY]).toBe(checksum(html));
  });

  it("refreshes the stylesheet on a second run without linking it twice", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    runCommand("--enable", options);
    fs.writeFileSync(options.assetFiles[0], "/* second */");
    expect(runCommand("--sync", options)).not.toContain("Quit VS Code");

    const htmlPath = path.join(appDir, "out", HTML_KEY);
    expect(fs.readFileSync(htmlPath, "utf8").split("comic.css")).toHaveLength(2);
    expect(fs.readFileSync(path.join(path.dirname(htmlPath), "overseer-comic", "comic.css"), "utf8")).toBe("/* second */");
  });

  it("restores every file on undo and stays off for later syncs", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    const originalFiles = fileContents(appDir);
    runCommand("--enable", options);
    runCommand("--undo", options);
    expect(fileContents(appDir)).toEqual(originalFiles);

    expect(runCommand("--sync", options)).toBe("Comic window is off");
    expect(fileContents(appDir)).toEqual(originalFiles);
  });

  it("does nothing on sync when it was never enabled", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    const originalFiles = fileContents(appDir);
    expect(runCommand("--sync", options)).toBe("Comic window is off");
    expect(fileContents(appDir)).toEqual(originalFiles);
  });

  it("patches the new folder after a VS Code update and asks for a check", () => {
    installVersion("aaa111", "1.0.0");
    runCommand("--enable", options);
    const updatedAppDir = installVersion("bbb222", "1.1.0");

    expect(runCommand("--sync", options)).toContain("changed from 1.0.0 to 1.1.0");
    expect(fs.readFileSync(path.join(updatedAppDir, "out", HTML_KEY), "utf8")).toContain("comic.css");
  });

  it("removes old backups on undo after VS Code updates in place, and keeps the update", () => {
    const appDir = installVersion("", "1.0.0");
    runCommand("--enable", options);
    installVersion("", "1.1.0", ORIGINAL_HTML.replace("<head>", "<head><!-- 1.1 -->"));
    const updatedFiles = Object.fromEntries(Object.entries(fileContents(appDir)).filter(([name]) => !name.includes("overseer")));

    expect(runCommand("--undo", options)).toContain("not patched");
    expect(fileContents(appDir)).toEqual(updatedFiles);
  });

  it("finishes a patch that stopped between its two writes, and still undoes it", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    const originalFiles = fileContents(appDir);
    runCommand("--enable", options);
    const htmlPath = path.join(appDir, "out", HTML_KEY);
    fs.copyFileSync(`${htmlPath}.overseer-backup`, htmlPath);

    runCommand("--enable", options);
    const html = fs.readFileSync(htmlPath, "utf8");
    expect(html).toContain("comic.css");
    expect(JSON.parse(fs.readFileSync(path.join(appDir, "product.json"), "utf8")).checksums[HTML_KEY]).toBe(checksum(html));
    runCommand("--undo", options);
    expect(fileContents(appDir)).toEqual(originalFiles);
  });

  it("deletes nothing on undo when the install is patched and a backup is missing", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    runCommand("--enable", options);
    fs.rmSync(path.join(appDir, "product.json.overseer-backup"));
    const patchedFiles = fileContents(appDir);

    expect(() => runCommand("--undo", options)).toThrow("Reinstall VS Code");
    expect(fileContents(appDir)).toEqual(patchedFiles);
  });

  it("keeps the last backup when an earlier undo stopped between its two renames", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    runCommand("--enable", options);
    const htmlPath = path.join(appDir, "out", HTML_KEY);
    fs.renameSync(`${htmlPath}.overseer-backup`, htmlPath);
    const halfUndoneFiles = fileContents(appDir);

    expect(() => runCommand("--undo", options)).toThrow("Reinstall VS Code");
    expect(fileContents(appDir)).toEqual(halfUndoneFiles);
  });

  it("still restores a half-done patch on undo", () => {
    const appDir = installVersion("aaa111", "1.0.0");
    const originalFiles = fileContents(appDir);
    runCommand("--enable", options);
    const htmlPath = path.join(appDir, "out", HTML_KEY);
    fs.copyFileSync(`${htmlPath}.overseer-backup`, htmlPath);

    runCommand("--undo", options);
    expect(fileContents(appDir)).toEqual(originalFiles);
  });

  it("keeps other settings when it turns the patch on", () => {
    installVersion("aaa111", "1.0.0");
    fs.mkdirSync(path.dirname(options.settingsPath), { recursive: true });
    fs.writeFileSync(options.settingsPath, JSON.stringify({ note: "mine" }));
    runCommand("--enable", options);
    expect(JSON.parse(fs.readFileSync(options.settingsPath, "utf8")).note).toBe("mine");
  });

  it.each([
    ["the stylesheet link is missing", "<html></html>", undefined],
    ["the checksum does not match", ORIGINAL_HTML, "something-else"],
  ])("changes nothing when %s", (_reason, html, storedChecksum) => {
    const appDir = installVersion("aaa111", "1.0.0", html, storedChecksum);
    const originalFiles = fileContents(appDir);
    expect(() => runCommand("--enable", options)).toThrow("workbench.html");
    expect(fileContents(appDir)).toEqual(originalFiles);
  });
});
