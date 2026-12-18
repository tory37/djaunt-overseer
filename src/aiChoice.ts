export type SessionAi = "claude" | "codex" | "antigravity";

export interface InstalledClis {
  isClaudeInstalled: boolean;
  isCodexInstalled: boolean;
  isAntigravityInstalled: boolean;
}

export interface AiPickItem {
  label: string;
  description: string;
  ai: SessionAi;
}

export type AiChoice = { kind: "auto"; ai: SessionAi } | { kind: "pick"; items: AiPickItem[] };

export const CLAUDE_BINARY_NAME = "claude";
export const CODEX_BINARY_NAME = "codex";
export const AGY_BINARY_NAME = "agy";

const CLAUDE_ITEM: AiPickItem = { label: "Claude", description: "Claude Code CLI", ai: "claude" };
const CODEX_ITEM: AiPickItem = { label: "GPT", description: "OpenAI Codex CLI", ai: "codex" };
const ANTIGRAVITY_ITEM: AiPickItem = { label: "Antigravity", description: "Google Antigravity CLI", ai: "antigravity" };

const AI_NAMES: Record<SessionAi, string> = { claude: "Claude", codex: "GPT", antigravity: "Antigravity" };

export function sessionAiName(ai: SessionAi): string {
  return AI_NAMES[ai];
}

export async function detectInstalledClis(isInstalled: (binaryName: string) => Promise<boolean>): Promise<InstalledClis> {
  const [isClaudeInstalled, isCodexInstalled, isAntigravityInstalled] = await Promise.all([
    isInstalled(CLAUDE_BINARY_NAME),
    isInstalled(CODEX_BINARY_NAME),
    isInstalled(AGY_BINARY_NAME),
  ]);
  return { isClaudeInstalled, isCodexInstalled, isAntigravityInstalled };
}

// With no CLI found the choice is Claude, so New Session never blocks.
export function aiChoice(installed: InstalledClis): AiChoice {
  const installedItems = [
    installed.isClaudeInstalled ? CLAUDE_ITEM : undefined,
    installed.isCodexInstalled ? CODEX_ITEM : undefined,
    installed.isAntigravityInstalled ? ANTIGRAVITY_ITEM : undefined,
  ].filter((item): item is AiPickItem => item !== undefined);
  if (installedItems.length === 0) {
    return { kind: "auto", ai: CLAUDE_ITEM.ai };
  }
  if (installedItems.length === 1) {
    return { kind: "auto", ai: installedItems[0].ai };
  }
  return { kind: "pick", items: installedItems };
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
