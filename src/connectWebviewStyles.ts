// Shared by the Connect view and the conversation tab: theme tokens, state tones, and chips. Colors come only from VS Code theme variables.
export const CONNECT_SHARED_CSS = `
  :root {
    color-scheme: light dark;
    --s1: 4px;
    --s2: 8px;
    --s3: 12px;
    --s4: 16px;
    --mono: var(--vscode-editor-font-family);
    --muted: var(--vscode-descriptionForeground);
    --hairline: var(--vscode-sideBarSectionHeader-border, var(--vscode-widget-border, transparent));
  }
  button { font: inherit; color: inherit; background: none; border: none; padding: 0; cursor: pointer; }
  :focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .chip {
    --c: var(--muted);
    flex-shrink: 0;
    height: 18px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid color-mix(in srgb, var(--c) 35%, transparent);
    border-radius: 9px;
    font: 10.5px/16px var(--mono);
    color: var(--c);
    background: color-mix(in srgb, var(--c) 16%, transparent);
  }
  /* The tones come after .chip so a chip's tone overrides its muted default. */
  .s-working { --c: var(--vscode-charts-blue); }
  .s-input { --c: var(--vscode-charts-yellow); }
  .s-blocked { --c: var(--vscode-charts-red); }
  .s-done { --c: var(--vscode-charts-green); }
  .s-message { --c: var(--muted); }
  .spacer { flex: 1; min-width: 0; }
  .meta { flex-shrink: 0; font: 11px var(--mono); color: var(--muted); }
  .link { font-size: 11.5px; color: var(--vscode-textLink-foreground); }
  .link:hover { text-decoration: underline; }
  .link.stop { color: var(--vscode-charts-red); }
  @keyframes breathe { 0%, 100% { opacity: .35; } 50% { opacity: .6; } }
  @keyframes march { to { stroke-dashoffset: -14; } }
  @keyframes flash { from { background: color-mix(in srgb, var(--vscode-charts-blue) 18%, transparent); } to { background: transparent; } }
  @keyframes travel { from { left: -12px; } to { left: 100%; } }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
  }
`;

export const CONNECT_SHARED_SCRIPT = `
  function toneClass(tone) {
    return "s-" + tone;
  }
  function element(tagName, className, text) {
    const created = document.createElement(tagName);
    if (className) {
      created.className = className;
    }
    if (text !== undefined) {
      created.textContent = text;
    }
    return created;
  }
  function chip(tone, label) {
    return element("span", "chip " + toneClass(tone), label);
  }
  function prefersReducedMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
`;
