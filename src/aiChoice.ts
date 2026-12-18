export type SessionAi = { cli: "claude" } | { cli: "codex"; model: string };

export interface InstalledClis {
  isClaudeInstalled: boolean;
  isCodexInstalled: boolean;
}

export interface AiPickItem {
  label: string;
  description: string;
  ai: SessionAi;
}

export type AiChoice = { kind: "auto"; ai: SessionAi } | { kind: "pick"; items: AiPickItem[] };

const CLAUDE_ITEM: AiPickItem = { label: "Claude", description: "Claude Code CLI", ai: { cli: "claude" } };

export function sessionAiName(ai: SessionAi): string {
  return ai.cli === "claude" ? "Claude" : "Codex";
}

export async function detectInstalledClis(isOnPath: (binaryName: string) => Promise<boolean>): Promise<InstalledClis> {
  const [isClaudeInstalled, isCodexInstalled] = await Promise.all([isOnPath("claude"), isOnPath("codex")]);
  return { isClaudeInstalled, isCodexInstalled };
}

// Without Codex the choice is Claude, even when Claude isn't found either, so New Session never blocks.
export function aiChoice(installed: InstalledClis, codexModels: string[]): AiChoice {
  if (!installed.isCodexInstalled) {
    return { kind: "auto", ai: CLAUDE_ITEM.ai };
  }
  const codexItems = codexModels.map(
    (model): AiPickItem => ({ label: `Codex · ${model}`, description: "OpenAI Codex CLI", ai: { cli: "codex", model } }),
  );
  const items = installed.isClaudeInstalled ? [CLAUDE_ITEM, ...codexItems] : codexItems;
  if (items.length === 1) {
    return { kind: "auto", ai: items[0].ai };
  }
  return { kind: "pick", items };
}

export function cachedForMs<T>(load: () => Promise<T>, ttlMs: number, nowMs: () => number): () => Promise<T> {
  let cached: { value: Promise<T>; loadedAtMs: number } | undefined;
  return () => {
    if (cached === undefined || nowMs() - cached.loadedAtMs >= ttlMs) {
      cached = { value: load(), loadedAtMs: nowMs() };
    }
    return cached.value;
  };
}
