export interface ClaudeModel {
  // Claude resolves each alias to the latest model in that family.
  alias: string;
  // Also how the names in Claude's own model menu begin.
  name: string;
  description: string;
}

export const CLAUDE_MODELS: readonly ClaudeModel[] = [
  { alias: "opus", name: "Opus", description: "Complex and everyday work" },
  { alias: "fable", name: "Fable", description: "The toughest challenges" },
  { alias: "sonnet", name: "Sonnet", description: "Simpler tasks" },
  { alias: "haiku", name: "Haiku", description: "Quick answers" },
];

const MODEL_ID_PATTERN = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/;

export function modelNameOf(modelId: string): string {
  const [, family, major, minor] = MODEL_ID_PATTERN.exec(modelId) ?? [];
  if (family === undefined) {
    return modelId;
  }
  const version = minor === undefined ? major : `${major}.${minor}`;
  return `${family[0].toUpperCase()}${family.slice(1)} ${version}`;
}
