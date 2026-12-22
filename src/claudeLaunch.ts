export const OVERSEER_CLAUDE_HOME_ENV_VAR = "OVERSEER_CLAUDE_HOME";

export function quoteForShell(text: string): string {
  const singleLine = text.replace(/[\r\n]+/g, " ");
  return `'${singleLine.replace(/'/g, `'\\''`)}'`;
}

export function launchShellCommand(claudeCommand: string): string {
  return `exec ${claudeCommand}`;
}

export function modelArgument(modelAlias: string | undefined): string {
  return modelAlias === undefined ? "" : ` --model ${quoteForShell(modelAlias)}`;
}

export function newSessionCommand(
  sessionId: string,
  sessionName: string | undefined,
  initialPrompt: string | undefined,
  appendedSystemPrompt?: string,
): string {
  const nameArgument = sessionName === undefined ? "" : ` -n ${quoteForShell(sessionName)}`;
  const systemPromptArgument = appendedSystemPrompt === undefined ? "" : ` --append-system-prompt ${quoteForShell(appendedSystemPrompt)}`;
  const promptArgument = initialPrompt === undefined ? "" : ` ${quoteForShell(initialPrompt)}`;
  return `claude --session-id ${sessionId}${nameArgument}${systemPromptArgument}${promptArgument}`;
}
