import { describe, expect, it } from "vitest";
import { modelNameOf } from "../../src/claudeModels";

describe("a model's name", () => {
  it.each([
    ["claude-opus-5-6", "Opus 5.6"],
    ["claude-opus-5-6[1m]", "Opus 5.6"],
    ["claude-haiku-4-5-20251001", "Haiku 4.5"],
    ["claude-sonnet-5", "Sonnet 5"],
    ["claude-sonnet-4-20250514", "Sonnet 4"],
    ["claude-3-5-sonnet-20241022", "claude-3-5-sonnet-20241022"],
    ["my-gateway/model", "my-gateway/model"],
  ])("of %s is %s", (modelId, name) => {
    expect(modelNameOf(modelId)).toBe(name);
  });
});
