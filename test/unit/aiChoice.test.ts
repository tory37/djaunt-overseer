import { describe, expect, it } from "vitest";
import { aiChoice, cachedForMs, detectInstalledClis, InstalledClis, sessionAiName } from "../../src/aiChoice";
import { agyWindowsInstallPath, newAgySessionCommand } from "../../src/agyLaunch";

const NONE_INSTALLED: InstalledClis = { isClaudeInstalled: false, isCodexInstalled: false, isAntigravityInstalled: false };

describe("detectInstalledClis", () => {
  it("reports each CLI found", async () => {
    const found = new Set(["codex", "agy"]);
    const installed = await detectInstalledClis(async (binaryName) => found.has(binaryName));
    expect(installed).toEqual({ isClaudeInstalled: false, isCodexInstalled: true, isAntigravityInstalled: true });
  });

  it("reports all three when all are found", async () => {
    const installed = await detectInstalledClis(async () => true);
    expect(installed).toEqual({ isClaudeInstalled: true, isCodexInstalled: true, isAntigravityInstalled: true });
  });
});

describe("aiChoice", () => {
  it("picks Claude without asking when it is the only AI found", () => {
    expect(aiChoice({ ...NONE_INSTALLED, isClaudeInstalled: true })).toEqual({ kind: "auto", ai: "claude" });
  });

  it("asks, with Claude listed, when Claude isn't found but one other AI is", () => {
    const pickedLabels = (choice: ReturnType<typeof aiChoice>) => (choice.kind === "pick" ? choice.items.map((item) => item.label) : choice.ai);
    expect(pickedLabels(aiChoice({ ...NONE_INSTALLED, isCodexInstalled: true }))).toEqual(["Claude", "GPT"]);
    expect(pickedLabels(aiChoice({ ...NONE_INSTALLED, isAntigravityInstalled: true }))).toEqual(["Claude", "Antigravity"]);
  });

  it("falls back to Claude when none is installed", () => {
    expect(aiChoice(NONE_INSTALLED)).toEqual({ kind: "auto", ai: "claude" });
  });

  it("offers the two installed AIs by name only", () => {
    const choice = aiChoice({ ...NONE_INSTALLED, isClaudeInstalled: true, isAntigravityInstalled: true });
    expect(choice.kind === "pick" ? choice.items.map((item) => [item.label, item.ai]) : []).toEqual([
      ["Claude", "claude"],
      ["Antigravity", "antigravity"],
    ]);
  });

  it("offers Claude, GPT, and Antigravity when all three are installed", () => {
    const choice = aiChoice({ isClaudeInstalled: true, isCodexInstalled: true, isAntigravityInstalled: true });
    expect(choice.kind === "pick" ? choice.items.map((item) => item.label) : []).toEqual(["Claude", "GPT", "Antigravity"]);
    expect(choice.kind === "pick" ? choice.items[1] : undefined).toEqual({ label: "GPT", description: "OpenAI Codex CLI", ai: "codex" });
  });
});

describe("sessionAiName", () => {
  it("names the AI", () => {
    expect(sessionAiName("claude")).toBe("Claude");
    expect(sessionAiName("codex")).toBe("GPT");
    expect(sessionAiName("antigravity")).toBe("Antigravity");
  });
});

describe("agy launch", () => {
  it("knows the Windows install path only on Windows", () => {
    expect(agyWindowsInstallPath("win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" })).toBe(
      "C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe",
    );
    expect(agyWindowsInstallPath("win32", {})).toBeUndefined();
    expect(agyWindowsInstallPath("darwin", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" })).toBeUndefined();
  });

  it("runs agy from PATH, or its install path in a form Git Bash runs", () => {
    expect(newAgySessionCommand(undefined)).toBe("agy");
    expect(newAgySessionCommand("C:\\Users\\it's me\\agy\\bin\\agy.exe")).toBe("'C:/Users/it'\\''s me/agy/bin/agy.exe'");
  });
});

describe("cachedForMs", () => {
  it("reuses the loaded value until the time to live passes", async () => {
    let nowMs = 0;
    let loadCount = 0;
    const load = cachedForMs(async () => ++loadCount, 1000, () => nowMs);
    expect(await load()).toBe(1);
    nowMs = 999;
    expect(await load()).toBe(1);
    nowMs = 1000;
    expect(await load()).toBe(2);
  });
});
