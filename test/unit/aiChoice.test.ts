import { describe, expect, it } from "vitest";
import { aiChoice, cachedForMs, detectInstalledClis, InstalledClis, sessionAiName } from "../../src/aiChoice";
import { agyWindowsInstallPath, newAgySessionCommand } from "../../src/agyLaunch";

const NONE_INSTALLED: InstalledClis = { isCodexInstalled: false, isAntigravityInstalled: false };

describe("detectInstalledClis", () => {
  it("reports each other CLI found and never probes for Claude", async () => {
    const probedNames: string[] = [];
    const installed = await detectInstalledClis(async (binaryName) => {
      probedNames.push(binaryName);
      return binaryName === "agy";
    });
    expect(installed).toEqual({ isCodexInstalled: false, isAntigravityInstalled: true });
    expect(probedNames.sort()).toEqual(["agy", "codex"]);
  });
});

describe("aiChoice", () => {
  it("picks Claude without asking when no other AI is found", () => {
    expect(aiChoice(NONE_INSTALLED)).toEqual({ kind: "auto", ai: "claude" });
  });

  it("asks, with Claude listed, when one other AI is found", () => {
    const pickedLabels = (choice: ReturnType<typeof aiChoice>) => (choice.kind === "pick" ? choice.items.map((item) => item.label) : choice.ai);
    expect(pickedLabels(aiChoice({ ...NONE_INSTALLED, isCodexInstalled: true }))).toEqual(["Claude", "GPT"]);
    expect(pickedLabels(aiChoice({ ...NONE_INSTALLED, isAntigravityInstalled: true }))).toEqual(["Claude", "Antigravity"]);
  });

  it("offers the two AIs by name only", () => {
    const choice = aiChoice({ ...NONE_INSTALLED, isAntigravityInstalled: true });
    expect(choice.kind === "pick" ? choice.items.map((item) => [item.label, item.ai]) : []).toEqual([
      ["Claude", "claude"],
      ["Antigravity", "antigravity"],
    ]);
  });

  it("offers Claude, GPT, and Antigravity when both other AIs are found", () => {
    const choice = aiChoice({ isCodexInstalled: true, isAntigravityInstalled: true });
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
