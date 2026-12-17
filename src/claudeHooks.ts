export const OVERSEER_DIR_NAME = "overseer";

type HookEntry = { type?: unknown; command?: unknown };
export type HookMatcher = { matcher?: unknown; hooks?: unknown };
export type ClaudeSettings = Record<string, unknown>;

export function hooksObject(settings: ClaudeSettings): Record<string, unknown> {
  const hooks = settings.hooks;
  return typeof hooks === "object" && hooks !== null && !Array.isArray(hooks) ? (hooks as Record<string, unknown>) : {};
}

export function eventMatchers(settings: ClaudeSettings, eventName: string): HookMatcher[] {
  const matchers = hooksObject(settings)[eventName];
  return Array.isArray(matchers) ? (matchers as HookMatcher[]) : [];
}

export function isOverseerMatcher(matcher: HookMatcher, scriptName: string): boolean {
  const hookEntries = Array.isArray(matcher?.hooks) ? (matcher.hooks as HookEntry[]) : [];
  return hookEntries.some(
    (hookEntry) =>
      typeof hookEntry?.command === "string" &&
      hookEntry.command.replace(/\\/g, "/").includes(`${OVERSEER_DIR_NAME}/${scriptName}`),
  );
}

// Leaves every other hook in place, and drops an event or the hooks key only when Overseer's entry was all it held.
export function withoutOverseerMatchers(
  settings: ClaudeSettings,
  eventNames: readonly string[],
  scriptName: string,
): ClaudeSettings {
  const hooks = { ...hooksObject(settings) };
  for (const eventName of eventNames) {
    const otherMatchers = eventMatchers(settings, eventName).filter((matcher) => !isOverseerMatcher(matcher, scriptName));
    if (otherMatchers.length > 0) {
      hooks[eventName] = otherMatchers;
    } else {
      delete hooks[eventName];
    }
  }
  const { hooks: _previousHooks, ...otherSettings } = settings;
  return Object.keys(hooks).length > 0 ? { ...otherSettings, hooks } : otherSettings;
}

export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}
