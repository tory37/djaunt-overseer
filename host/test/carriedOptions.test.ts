import { describe, expect, it } from "vitest";
import { resolveLoginShell } from "../../src/loginShell";
import { carriedOptionsOf, claudeArgumentsOf, doWordsSurviveShell, quotedWords, resumeWords } from "../src/carriedOptions";
import { existsSync } from "fs";

describe("the options that go on", () => {
  it("keep limits and added files, and leave out the session, its name, its model and its first prompt", () => {
    const started = ["--session-id", "1", "-n", "Fix it", "--model", "opus", "--settings=mine.json", "--add-dir", "a", "b", "--strict-mcp-config", "--tools", "", "--effort", "high", "the prompt"];
    expect(carriedOptionsOf(started)).toEqual({
      words: ["--settings=mine.json", "--add-dir", "a", "b", "--strict-mcp-config", "--tools", "", "--effort=high"],
      startMode: undefined,
    });
  });

  it.each([[["--resume", "1", "--verbose"]], [["-r", "--verbose"]], [["--continue", "--verbose", "--", "--unknown"]], [["--resume=1", "--verbose"]]])("understand %j", (started) => {
    expect(carriedOptionsOf(started)?.words).toEqual(["--verbose"]);
  });

  it.each([[["--brand-new-limit"]], [["-p", "hello"]], [["--settings"]], [["--constructor"]]])("are refused for %j", (started) => {
    expect(carriedOptionsOf(started)).toBeUndefined();
  });
});

describe("the permission mode", () => {
  const modeOf = (started: string[], lastMode?: string): string[] => resumeWords(carriedOptionsOf(started)!, lastMode);

  it("is never looser than the one in force", () => {
    expect(modeOf(["--dangerously-skip-permissions"], "bypassPermissions")).toEqual(["--permission-mode", "bypassPermissions"]);
    expect(modeOf(["--dangerously-skip-permissions"], "default")).toEqual(["--permission-mode", "default"]);
    expect(modeOf(["--dangerously-skip-permissions"], "plan")).toEqual(["--permission-mode", "plan"]);
    expect(modeOf(["--permission-mode", "plan"], "bypassPermissions")).toEqual([]);
    expect(modeOf(["--permission-mode", "plan"])).toEqual(["--permission-mode", "plan"]);
    expect(modeOf([], "acceptEdits")).toEqual(["--permission-mode", "acceptEdits"]);
    expect(modeOf([])).toEqual([]);
  });
});

describe("the program", () => {
  it("is Claude by its own name, or by npm's folder in Node", () => {
    expect(claudeArgumentsOf("C:\\bin\\claude.exe", ["claude", "--verbose"])).toEqual(["--verbose"]);
    expect(claudeArgumentsOf("C:\\bin\\claude.exe.old.1767323041", ["claude"])).toEqual([]);
    expect(claudeArgumentsOf("C:\\bin\\claude.exe.old.1797626482733.38764", ["claude"])).toEqual([]);
    expect(claudeArgumentsOf("C:\\bin\\claude.exe.old.1797626482733.evil.exe", ["claude"])).toBeUndefined();
    const script = "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js";
    expect(claudeArgumentsOf("C:\\node\\node.exe", ["node", script, "-c"])).toEqual(["-c"]);
    expect(claudeArgumentsOf("C:\\node\\node.exe", ["node", "server.js", script])).toBeUndefined();
    expect(claudeArgumentsOf("C:\\bin\\notclaude.exe", ["claude"])).toBeUndefined();
    expect(claudeArgumentsOf("C:\\Windows\\System32\\bash.exe", ["bash", "-c", "claude"])).toBeUndefined();
  });
});

describe("the shell check", () => {
  const loginShell = resolveLoginShell(process.platform, process.env, existsSync)!;

  it("passes what Git Bash leaves alone, and refuses what it rewrites", async () => {
    expect(await doWordsSurviveShell(loginShell, ["--append-system-prompt=it's\ntwo $HOME lines", "--add-dir", "C:\\Code\\my app"])).toBe(true);
    expect(await doWordsSurviveShell(loginShell, ["--disallowedTools", "Read(/etc/hosts)", "/usr/bin/thing"])).toBe(false);
  });

  it("quotes every word", () => {
    expect(quotedWords(["it's", ""])).toBe(` 'it'\\''s' ''`);
  });
});