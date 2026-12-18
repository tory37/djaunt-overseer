import { describe, expect, it } from "vitest";
import { aiChoice, cachedForMs, detectInstalledClis, sessionAiName } from "../../src/aiChoice";

const MODELS = ["gpt-6-luna", "gpt-6.3-astra"];

describe("detectInstalledClis", () => {
  it("reports each CLI found on PATH", async () => {
    const onPath = new Set(["codex"]);
    const installed = await detectInstalledClis(async (binaryName) => onPath.has(binaryName));
    expect(installed).toEqual({ isClaudeInstalled: false, isCodexInstalled: true });
  });

  it("reports both when both are found", async () => {
    const installed = await detectInstalledClis(async () => true);
    expect(installed).toEqual({ isClaudeInstalled: true, isCodexInstalled: true });
  });
});

describe("aiChoice", () => {
  it("picks Claude without asking when only Claude is installed", () => {
    expect(aiChoice({ isClaudeInstalled: true, isCodexInstalled: false }, MODELS)).toEqual({ kind: "auto", ai: { cli: "claude" } });
  });

  it("falls back to Claude when neither is installed", () => {
    expect(aiChoice({ isClaudeInstalled: false, isCodexInstalled: false }, MODELS)).toEqual({ kind: "auto", ai: { cli: "claude" } });
  });

  it("offers Claude and each Codex model when both are installed", () => {
    const choice = aiChoice({ isClaudeInstalled: true, isCodexInstalled: true }, MODELS);
    expect(choice.kind).toBe("pick");
    const items = choice.kind === "pick" ? choice.items : [];
    expect(items.map((item) => item.label)).toEqual(["Claude", "Codex · gpt-6-luna", "Codex · gpt-6.3-astra"]);
    expect(items[1]).toMatchObject({ description: "OpenAI Codex CLI", ai: { cli: "codex", model: "gpt-6-luna" } });
  });

  it("offers only the Codex models when only Codex is installed", () => {
    const choice = aiChoice({ isClaudeInstalled: false, isCodexInstalled: true }, MODELS);
    expect(choice.kind === "pick" ? choice.items.map((item) => item.ai) : []).toEqual([
      { cli: "codex", model: "gpt-6-luna" },
      { cli: "codex", model: "gpt-6.3-astra" },
    ]);
  });

  it("picks the one Codex model without asking when only Codex is installed", () => {
    expect(aiChoice({ isClaudeInstalled: false, isCodexInstalled: true }, ["gpt-6-luna"])).toEqual({
      kind: "auto",
      ai: { cli: "codex", model: "gpt-6-luna" },
    });
  });
});

describe("sessionAiName", () => {
  it("names the CLI", () => {
    expect(sessionAiName({ cli: "claude" })).toBe("Claude");
    expect(sessionAiName({ cli: "codex", model: "gpt-6-luna" })).toBe("Codex");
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
