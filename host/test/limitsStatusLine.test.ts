import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeSettingsPath, claudeSettingsWithLimitsPath, limitsScriptPath, ownStatusLinePath, removeClaudeSettings } from "../src/hostFiles";
import { claudeSettingsFor } from "../src/limitsStatusLine";
import { writeClaudeSettings } from "../src/permissionHook";

let workDir: string;
let directory: string;
let claudeHome: string;
let project: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-line-"));
  [directory, claudeHome, project] = ["host", "home/.claude", "home/repo/app"].map((folder) => path.join(workDir, folder));
  [directory, claudeHome, project].forEach((folder) => fs.mkdirSync(folder, { recursive: true }));
  vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
  writeClaudeSettings(directory, "node", "cli.js");
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10 });
});

function write(file: string, content: unknown): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

const settingsFile = (): string => claudeSettingsFor(directory, claudeHome, project);
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, "utf8"));

describe("a hosted Claude's settings", () => {
  it("run the user's own status line inside Overseer's, beside the permission hook, and never touch the user's file", () => {
    const own = { type: "command", command: "bash ~/line.sh", padding: 1 };
    const userFile = write(path.join(claudeHome, "settings.json"), { statusLine: own, env: { SECRET: "private" } });
    const before = fs.readFileSync(userFile, "utf8");
    const { hooks, statusLine, ...others } = readJson(settingsFile());
    expect(others).toEqual({});
    expect(hooks).toEqual(readJson(claudeSettingsPath(directory)).hooks);
    expect(statusLine.padding).toBe(1);
    expect(statusLine.command).toMatch(/^sh ".*claude-limits\.sh" ".*\/overseer\/limits" ".*" "\$PSHOME"$/);
    expect(fs.readFileSync(ownStatusLinePath(directory), "utf8")).toBe("bash ~/line.sh");
    expect(fs.readFileSync(userFile, "utf8")).toBe(before);
    expect(fs.readdirSync(claudeHome)).toEqual(["settings.json"]);

    write(userFile, { statusLine: { ...own, command: "echo new" } });
    settingsFile();
    expect(fs.readFileSync(ownStatusLinePath(directory), "utf8")).toBe("echo new");
  });

  it("add a silent status line for a user without one", () => {
    expect(readJson(settingsFile()).statusLine.command).toMatch(/^sh ".*claude-limits\.sh" ".*\/overseer\/limits"$/);
  });

  it.each(["settings.json", "settings.local.json"])("leave a status line in a project's %s alone, also from a subfolder", (fileName) => {
    write(path.join(path.dirname(project), ".claude", fileName), { statusLine: { type: "command", command: "echo repo" } });
    expect(settingsFile()).toBe(claudeSettingsPath(directory));
  });

  it("have no status line when one could be hidden, or is already Overseer's", () => {
    const userFile = path.join(claudeHome, "settings.json");
    for (const content of ["{ broken", "[]", { statusLine: "odd" }, { statusLine: { type: "command", command: "sh '/x/claude-limits.sh' '/y' || :" } }]) {
      write(userFile, content);
      expect(settingsFile()).toBe(claudeSettingsPath(directory));
    }
    write(userFile, {});
    const projectFile = write(path.join(project, ".claude", "settings.json"), "{ broken");
    expect(settingsFile()).toBe(claudeSettingsPath(directory));
    fs.rmSync(projectFile);
    vi.stubEnv("CLAUDE_CONFIG_DIR", "elsewhere");
    expect(settingsFile()).toBe(claudeSettingsPath(directory));
  });

  it("are removed with everything that belongs to them", () => {
    expect(settingsFile()).toBe(claudeSettingsWithLimitsPath(directory));
    expect(fs.existsSync(limitsScriptPath(directory))).toBe(true);
    removeClaudeSettings(directory);
    expect(fs.readdirSync(directory)).toEqual([]);
  });
});
