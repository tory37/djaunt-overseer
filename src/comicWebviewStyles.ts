const COMIC_THEME_BODY = 'body[data-vscode-theme-id="Overseer Comic"]';

function comicFontFaces(mediaUri: string): string {
  const fontFace = (family: string, weight: number, fileName: string) =>
    `@font-face { font-family: "${family}"; font-weight: ${weight}; src: url("${mediaUri}/fonts/${fileName}") format("woff2"); }`;
  return [
    fontFace("Overseer Display", 400, "anton-latin-400-normal.woff2"),
    fontFace("Overseer Condensed", 600, "barlow-condensed-latin-600-normal.woff2"),
    fontFace("Overseer Condensed", 700, "barlow-condensed-latin-700-normal.woff2"),
    fontFace("Overseer Lettering", 700, "comic-neue-latin-700-normal.woff2"),
  ].join("\n  ");
}

function comicThemeCss(mediaUri: string, viewCss: string): string {
  return `
  ${comicFontFaces(mediaUri)}
  ${COMIC_THEME_BODY} {
    --comic-font: "Overseer Condensed", "Segoe UI", sans-serif;
    --comic-display-font: "Overseer Display", Impact, sans-serif;
    --comic-lettering-font: "Overseer Lettering", "Comic Sans MS", sans-serif;
    --comic-gutter: var(--vscode-modernUI-shellBackground, #030406);
    --comic-panel: var(--vscode-sideBar-background);
    --comic-sky: #0c1622;
${viewCss}  }
`;
}

// The Connect view and the conversation tab share these parts, as they do in connectWebviewStyles.ts.
const CONNECT_PARTS_CSS = `.chip { border-radius: 0; font: 700 12px/16px var(--comic-font); letter-spacing: 0.06em; text-transform: uppercase; }
    .link { font: 700 14px/1.2 var(--comic-font); letter-spacing: 0.03em; }`;

// Each view's comic CSS goes after its own styles, so equal selectors resolve to the comic look. Other themes match none of it.
export function comicSessionCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    --comic-mask-top: 44.7vw;
    --comic-figure-space: clamp(0px, calc(100vh - 260px), 170px);
    background: var(--comic-panel);

    &::before {
      content: "Djaunt";
      position: fixed;
      left: 2vw;
      bottom: 0;
      font: 400 34vw/1 var(--comic-display-font);
      letter-spacing: -0.03em;
      text-transform: uppercase;
      white-space: nowrap;
      color: #32170c;
      transform: rotate(-5deg);
      pointer-events: none;
    }
    #root { position: relative; }

    h1 { font: 400 22px/1.2 var(--comic-display-font); letter-spacing: 0.02em; }
    .scroll:not(.centered) { padding-bottom: 46vw; }
    .header { padding-bottom: var(--s3); background: linear-gradient(var(--comic-panel), var(--comic-sky)); }
    .title-line { flex-wrap: wrap; row-gap: 0; }
    .title-line > h1 { flex-basis: 60%; }
    .header-status { flex: 0 0 calc(100% - 22px); max-width: none; margin-left: 22px; }
    .where { margin: 0; padding: var(--s1) 0 var(--s2); border: solid var(--comic-gutter); border-width: 6px 0; background: var(--comic-panel); }
    .where-line { font: 700 14px/1.35 var(--comic-lettering-font); }
    .section-heading h2 { font: 700 15px/1 var(--comic-font); letter-spacing: 0.14em; color: var(--vscode-foreground); }

    .next {
      margin: 0;
      padding: var(--s3);
      background: var(--comic-sky) url("${mediaUri}/comic-splash.svg") 50% min(0px, calc(90px - var(--comic-mask-top))) / 100% auto no-repeat;
    }
    .state-sentence {
      position: relative;
      width: fit-content;
      max-width: 240px;
      margin: 0 0 calc(var(--s4) + var(--comic-figure-space));
      padding: 14px 24px;
      border-radius: 50% / 48%;
      font: 700 14px/1.35 var(--comic-lettering-font);
      text-align: center;
      text-wrap: balance;
      color: #0a0d12;
      background: #f6f7f9;
    }
    .state-sentence.elsewhere { color: #8a3a00; box-shadow: inset 0 0 0 2px #c25a00; }
    .state-sentence::after {
      content: "";
      position: absolute;
      top: calc(100% - 4px);
      left: 56%;
      width: 26px;
      height: 24px;
      background: inherit;
      clip-path: polygon(0 0, 62% 0, 100% 100%);
    }
    .button { height: 36px; border-radius: 0; font: 700 16px/1 var(--comic-font); letter-spacing: 0.03em; }
    .button.compact { height: var(--row-height); font-size: 14px; }
    .button.outline { background: var(--comic-panel); }

    .work { margin-top: 0; padding-top: var(--s2); padding-bottom: var(--s2); border-top: 6px solid var(--comic-gutter); background: var(--comic-panel); }
    .ws-title, .label, .disclosure { font-family: var(--comic-font); font-size: 15px; font-weight: 600; }
    .link-row > .label { font-size: 13px; line-height: 17px; }
    .unsorted .ws-title { font-weight: 400; }
    .kind-badge, .icon-button, .rename-input, .menu { border-radius: 0; }
    .empty { margin: var(--s4); border: 1px solid var(--vscode-widget-border); background: var(--comic-panel); }
    .empty .lead { font: 400 18px/1.2 var(--comic-display-font); letter-spacing: 0.03em; }
`,
  );
}

// The requester's balloon is pale blue and the peer's is white, so the sides read apart without the tail.
export function comicConversationCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    --comic-ink: #0a0d12;
    --comic-ink-muted: #46505e;
    ${CONNECT_PARTS_CSS}
    .page { position: relative; }
    .conv-head { gap: var(--s2); border-bottom: 6px solid var(--comic-gutter); background: var(--comic-panel); }
    .cable { font: 400 18px/1.2 var(--comic-display-font); letter-spacing: 0.02em; }
    .btn { height: 28px; border-radius: 0; font: 700 14px/1 var(--comic-font); letter-spacing: 0.03em; }
    .brief { border-radius: 0; background: var(--comic-panel); }
    .brief dt { font: 700 14px/1.3 var(--comic-font); letter-spacing: 0.06em; text-transform: uppercase; }
    .brief dd { font: 700 14px/1.35 var(--comic-lettering-font); }
    .chat { gap: 24px; }
    .bubble, .msg.right .bubble {
      position: relative;
      margin-bottom: 12px;
      padding: var(--s3) var(--s4);
      border: 0;
      border-radius: 20px;
      font: 700 14px/1.45 var(--comic-lettering-font);
      color: var(--comic-ink);
      background: #f6f7f9;
    }
    .msg.right .bubble { background: #cfe3f7; }
    .bubble::after {
      content: "";
      position: absolute;
      top: calc(100% - 2px);
      left: 24px;
      width: 24px;
      height: 18px;
      background: inherit;
      clip-path: polygon(0 0, 75% 0, 0 100%);
    }
    .msg.right .bubble::after { left: auto; right: 24px; transform: scaleX(-1); }
    .bubble .prog { font: 700 14px/1.35 var(--comic-font); color: var(--comic-ink-muted); }
    .marker { font: 700 14px/1 var(--comic-font); letter-spacing: 0.08em; text-transform: uppercase; }
    .composer { border-radius: 0; background: var(--comic-panel); }
`,
  );
}

export function comicConnectCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    ${CONNECT_PARTS_CSS}
    .board { background: linear-gradient(var(--comic-sky), var(--comic-panel)); }
    .node .nm { font: 600 13px/1.2 var(--comic-font); }
    .warn { border-radius: 0; font: 700 12px/14px var(--comic-font); }
    .section-header { height: 32px; border-top: 6px solid var(--comic-gutter); font: 700 15px/1 var(--comic-font); letter-spacing: 0.14em; }
    .count { border-radius: 0; }
    .pair { font: 600 14px/1.3 var(--comic-font); }
    .progress { font: 700 13px/1.35 var(--comic-lettering-font); }
    .feed .what b { font: 600 14px/1.3 var(--comic-font); }
    .empty .headline { font: 400 18px/1.2 var(--comic-display-font); letter-spacing: 0.03em; }
`,
  );
}

// The list and form views below keep plain text in their rows; only headings, labels, and buttons take the comic fonts.
export function comicJiraCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    --header-height: 34px;
    .section-header { border-top: 6px solid var(--comic-gutter); }
    .section-name { font: 700 15px/1 var(--comic-font); letter-spacing: 0.14em; }
    .count, .icon-button, .filter-input { border-radius: 0; }
    .status { border-radius: 0; font: 700 12px/16px var(--comic-font); letter-spacing: 0.06em; text-transform: uppercase; }
    .summary { font: 600 15px/1.25 var(--comic-font); }
    .button { border-radius: 0; font: 700 14px/1 var(--comic-font); letter-spacing: 0.03em; }
    .empty { font: 400 18px/1.2 var(--comic-display-font); letter-spacing: 0.03em; }
`,
  );
}

export function comicHistoryCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    button:not(.icon-button) { font: 700 14px/1 var(--comic-font); letter-spacing: 0.03em; }
    .scope button:not([aria-checked="true"]) { font-weight: 600; }
    .toolbar { border-bottom: 6px solid var(--comic-gutter); background: var(--comic-panel); }
    .list { border-color: var(--comic-gutter); border-right-width: 6px; background: var(--comic-panel); }
    .item .title { font: 600 15px/20px var(--comic-font); }
    .detail h1, .confirm h1 { font: 400 26px/1.2 var(--comic-display-font); letter-spacing: 0.02em; }
    .prose h2, .confirm h2 { font: 700 15px/1.2 var(--comic-font); letter-spacing: 0.14em; color: var(--vscode-foreground); }
    .facts dt { font: 700 14px/1.2 var(--comic-font); letter-spacing: 0.06em; text-transform: uppercase; }
    @media (max-width: 719px) {
      .list { border-right-width: 0; border-bottom-width: 6px; }
    }
`,
  );
}

export function comicPreviewCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    header { border-bottom: 6px solid var(--comic-gutter); background: var(--comic-panel); }
    h1 { font: 400 26px/32px var(--comic-display-font); letter-spacing: 0.02em; }
    h2 { font: 700 16px/1 var(--comic-font); letter-spacing: 0.14em; }
    .count, .button, .icon-button, .commit { border-radius: 0; }
    .button { font: 700 16px/1 var(--comic-font); letter-spacing: 0.03em; }
    .summary { border-radius: 0; }
    .summary:not(.empty) { border-color: transparent; font: 700 14px/1.45 var(--comic-lettering-font); color: #0a0d12; background: #f3e3ae; }
    .summary:not(.empty) :is(.caption, .summary-prompt) { color: #46505e; }
    .summary:not(.empty) .summary-prompt .codicon { color: #8a4b00; }
    .summary:not(.empty) .link-button { color: #0a4a8a; }
    .summary:not(.empty) :focus-visible { outline-color: #0a0d12; }
`,
  );
}

export function comicSettingsCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    h1 { font: 400 30px/1.2 var(--comic-display-font); letter-spacing: 0.02em; }
    h2 { font: 700 18px/1.2 var(--comic-font); letter-spacing: 0.1em; text-transform: uppercase; }
    section { margin: 0 -16px; padding: 16px; border-top: 6px solid var(--comic-gutter); background: var(--comic-panel); }
    .toc a { font: 600 15px/28px var(--comic-font); letter-spacing: 0.03em; }
    button:not(.icon-button, .link) { font: 700 14px/1.2 var(--comic-font); letter-spacing: 0.03em; }
`,
  );
}
