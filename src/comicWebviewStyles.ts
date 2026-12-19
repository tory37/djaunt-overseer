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
    --comic-gutter: var(--vscode-modernUI-shellBackground, #04070e);
    --comic-panel: var(--vscode-sideBar-background);
    --comic-rule: var(--vscode-widget-border);
    --comic-gold: var(--vscode-button-background);
    --comic-paper: #fff8e7;
    --comic-ink: #090f1c;
    --comic-dots: radial-gradient(#050a1570 1px, transparent 1.2px) 0 0 / 5px 5px;
    --comic-banner:
      linear-gradient(112deg, #122039 20%, transparent 74%),
      linear-gradient(112deg, transparent 68%, #080f2080 68% 69%, transparent 69% 71%, #080f2080 71% 73%, transparent 73%),
      var(--comic-dots), #274569;
    --comic-title: 400 clamp(24px, 4vw, 34px)/1.2 var(--comic-display-font);
    --comic-label: 700 16px/1.2 var(--comic-font);
    --comic-shadow: 3px 3px 0 var(--comic-gutter);

    h1, .cable {
      font: var(--comic-title);
      text-transform: uppercase;
      letter-spacing: .035em;
      color: var(--comic-paper);
      text-shadow: 2px 2px var(--comic-gutter), 3px 3px #ca503a;
    }
    h2, .section-name, .section-header {
      font: var(--comic-label);
      letter-spacing: .1em;
      text-transform: uppercase;
      color: var(--comic-gold);
    }
    .section-header, .section-heading {
      background: var(--comic-banner);
      border-top: 4px solid var(--comic-gutter);
      height: 36px;
      box-sizing: border-box;
    }
    .count, .icon-button, .button, .btn { border-radius: 0; }
    .button, .btn, button.primary {
      font: var(--comic-label);
      letter-spacing: .04em;
      text-transform: uppercase;
      box-shadow: var(--comic-shadow);
    }
    .primary:focus-visible, button[aria-checked="true"]:focus-visible {
      outline: 2px solid var(--comic-ink);
      outline-offset: -3px;
    }
    input::placeholder { color: var(--vscode-input-placeholderForeground); opacity: 1; }
${viewCss}  }
`;
}

// State labels use the same solid inks on both sides of a conversation.
const CONNECT_PARTS_CSS = `
    .chip.stale { outline: 2px dashed currentColor; outline-offset: -4px; }
    .chip {
      border: 0;
      border-radius: 0;
      font: 700 12px/18px var(--comic-font);
      letter-spacing: .05em;
      text-transform: uppercase;
      color: var(--comic-ink);
      background: var(--c);
    }
    .link { font: 700 15px/1.4 var(--comic-font); letter-spacing: .03em; }`;

// Each view's comic CSS goes after its own styles. Other themes match none of it.
export function comicSessionCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    .header { padding-block: 16px; background: var(--comic-banner); }
    .title-line { flex-wrap: wrap; }
    .title-line h1 {
      flex-basis: calc(100% - 48px);
      font-size: clamp(20px, 7.5vw, 28px);
      text-wrap: balance;
      white-space: normal;
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
    }
    .header-status { flex-basis: calc(100% - 22px); max-width: none; margin-left: 22px; }
    .header-status .name { font: 700 14px/1 var(--comic-font); text-transform: uppercase; letter-spacing: .06em; }
    .header-status .name, .short-status { color: color-mix(in srgb, var(--status-color, var(--muted)) 80%, white); }
    .meta-line { margin-left: 22px; }
    .where {
      position: relative;
      margin: 0;
      padding-bottom: 12px;
      border-block: 4px solid var(--comic-gutter);
      background: var(--comic-paper);
      color: var(--comic-ink);
    }
    .where .section-heading { border: none; background: none; }
    .where h2 {
      flex: none;
      padding: 2px 12px;
      background: var(--comic-gold);
      color: var(--comic-ink);
      transform: skew(-10deg);
      box-shadow: 2px 2px var(--comic-ink);
    }
    .where-line { font: 700 15px/1.35 var(--comic-lettering-font); overflow-wrap: anywhere; }
    .where-caption { color: #475365; }
    .where::after {
      content: "";
      position: absolute;
      top: calc(100% - 1px);
      left: 26%;
      width: 36px;
      height: 24px;
      background: linear-gradient(40deg, var(--comic-gutter) 43%, var(--comic-paper) 44%);
      clip-path: polygon(0 0, 75% 0, 100% 100%);
      z-index: 1;
    }
    .next {
      margin: 0;
      padding: 0 16px 12px;
      background: url("${mediaUri}/comic-skyline.svg") center / cover;
    }
    .next::before {
      content: "";
      display: block;
      margin-inline: -16px;
      height: clamp(128px, 20vh, 172px);
      background:
        url("${mediaUri}/mask-logo.svg") center 16% / auto 58% no-repeat,
        url("${mediaUri}/comic-mantle.svg") center / auto 100% no-repeat;
    }
    .main-actions { margin: 0; }
    .button { height: 32px; }
    .button.compact { height: var(--row-height); font-size: 14px; }
    .button.outline { background: var(--comic-panel); border-color: var(--comic-gold); color: var(--comic-gold); }
    .work { margin: 0; padding: 0 0 8px; border: 0; }
    .work .section-heading h2 { color: var(--comic-gold); }
    .ws-title, .disclosure { font: 600 16px/1.2 var(--comic-font); }
    .ws-group.done, .reference-kind { opacity: 1; }
    .ws-group.done .ws-title { color: var(--muted); }
    .link-row { padding-block: 4px; }
    .kind-badge, .rename-input, .menu { border-radius: 0; }
    .empty { margin: 16px; padding: 0 0 16px; border: 2px solid var(--comic-gutter); background: var(--comic-banner); }
    .empty::before {
      content: "";
      display: block;
      height: 120px;
      margin-bottom: 12px;
      background:
        url("${mediaUri}/mask-logo.svg") center / auto 68% no-repeat,
        url("${mediaUri}/comic-skyline.svg") center / cover;
    }
    .empty p { padding-inline: 12px; }
    .empty .lead { font: 400 20px/1.25 var(--comic-display-font); }
`,
  );
}

export function comicConversationCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    ${CONNECT_PARTS_CSS}
    .page { max-width: 920px; margin-inline: auto; }
    .conv-head { gap: 8px; padding: 16px; border-bottom: 4px solid var(--comic-gutter); background: var(--comic-banner); }
    .cable { font-size: clamp(18px, 3vw, 26px); overflow-wrap: anywhere; }
    .cable .wire { width: clamp(20px, 5vw, 56px); background: var(--c); }
    .wire i { background: var(--comic-paper); }
    .btn { height: 28px; font-size: 14px; background: var(--comic-ink); }
    .btn:hover { background: color-mix(in srgb, var(--comic-ink), white 18%); }
    .brief {
      margin: 16px;
      padding: 12px 16px;
      gap: 4px 16px;
      border: 1px solid var(--comic-rule);
      border-radius: 0;
      background: var(--comic-panel);
      box-shadow: var(--comic-shadow);
    }
    .brief dt { font: 700 14px/1.4 var(--comic-font); color: var(--comic-gold); letter-spacing: .06em; text-transform: uppercase; }
    .brief dd { font-size: 13px; line-height: 1.5; }
    .chat { gap: 20px; padding: 4px 20px 24px; }
    .msg { gap: 8px; }
    .env { flex-wrap: wrap; overflow-wrap: anywhere; }
    .msg.right .env { justify-content: flex-end; }
    .bubble, .msg.right .bubble {
      position: relative;
      margin-bottom: 12px;
      padding: 16px 20px;
      border: 0;
      border-radius: 24px;
      font: 700 16px/1.4 var(--comic-lettering-font);
      color: var(--comic-ink);
      background: var(--comic-paper);
      filter: drop-shadow(3px 4px 0 var(--comic-gutter));
    }
    .msg.right .bubble { background: #bde3ff; }
    .bubble::after {
      content: "";
      position: absolute;
      top: calc(100% - 2px);
      left: 24px;
      width: 32px;
      height: 20px;
      background: inherit;
      clip-path: polygon(20% 0, 100% 0, 0 100%);
    }
    .msg.right .bubble::after { left: auto; right: 24px; transform: scaleX(-1); }
    .bubble .prog { font: 700 15px/1.35 var(--comic-font); color: #324161; }
    .marker { font: var(--comic-label); color: var(--comic-gold); letter-spacing: .08em; text-transform: uppercase; }
    .marker::before, .marker::after { height: 4px; background: repeating-linear-gradient(-60deg, currentColor 0 3px, transparent 3px 6px); }
    .composer { border: 0; text-align: center; background: var(--comic-panel); }
    @media (max-width: 520px) {
      .chat { padding-inline: 12px; }
      .msg { max-width: 94%; }
      .brief { grid-template-columns: 1fr; }
      .conv-head .meta { flex-basis: 100%; }
    }
`,
  );
}

export function comicConnectCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    ${CONNECT_PARTS_CSS}
    .board { height: 232px; background: linear-gradient(#0a1734b8, #09142aa8), url("${mediaUri}/comic-skyline.svg") center / cover; }
    .edge { stroke-width: 3; }
    .node .nm { padding: 2px 6px; box-sizing: border-box; font: 700 14px/1.2 var(--comic-font); background: var(--comic-ink); }
    .node .tag { font: 700 11px/12px var(--comic-font); }
    .node.linked .jack { box-shadow: 0 0 0 2px var(--comic-ink), 0 0 0 4px var(--comic-gold); }
    .warn { border-radius: 0; font: 700 12px/14px var(--comic-font); }
    .row { padding-block: 12px; gap: 4px; }
    .row-top { flex-wrap: wrap; gap: 4px; }
    .row.stale { opacity: 1; color: var(--muted); }
    .pair, .feed .what b { font: 600 15px/1.3 var(--comic-font); }
    .row-top .pair { font-weight: 700; font-size: 18px; overflow: hidden; text-overflow: ellipsis; display: block; }
    .progress { font: 700 15px/1.35 var(--comic-lettering-font); }
    .feed .row { padding-block: 8px; }
    .feed .what { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
    .feed .what b { color: var(--vscode-charts-blue); }
    .feed .what b:last-of-type::after { content: ""; display: block; }
    .empty .headline { font: 400 18px/1.2 var(--comic-display-font); letter-spacing: .03em; }
`,
  );
}

export function comicUsageCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    h2 { font: var(--comic-label); letter-spacing: .04em; }
    h3, .amount { font: 700 15px/1.2 var(--comic-font); }
    .detail { font: 600 14px/1.2 var(--comic-font); }
    .claude { --fill: var(--comic-gold); }
    .track { height: 6px; border-radius: 0; }
`,
  );
}

export function comicJiraCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    --filter-input-height: 28px;
    --filter-bar-height: calc(var(--filter-input-height) + 16px);
    .filter-input { border-radius: 0; }
    .section.quiet { opacity: 1; }
    .section.quiet .section-name { color: var(--muted); }
    .section-header:hover .section-name { color: var(--comic-paper); }
    .row { padding-block: 12px; gap: 4px; border-bottom-width: 2px; }
    .status {
      border-radius: 0;
      border-color: currentColor;
      font: 700 12px/16px var(--comic-font);
      letter-spacing: .06em;
      text-transform: uppercase;
      background: var(--comic-ink);
      color: color-mix(in srgb, var(--status-color) 80%, white);
    }
    .summary { font: 600 17px/1.2 var(--comic-font); }
    .details { font-size: 12px; }
    .button { font-size: 14px; }
`,
  );
}

export function comicHistoryCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    button:not(.icon-button) { font: 700 15px/1 var(--comic-font); letter-spacing: .02em; }
    .toolbar { flex-wrap: wrap; border-bottom: 4px solid var(--comic-gutter); background: var(--comic-panel); }
    .scope button[aria-checked="true"] { color: var(--comic-ink); background: var(--comic-gold); }
    .list { border-color: var(--comic-gutter); border-right-width: 4px; background: var(--comic-panel); }
    .item { height: 56px; padding-block: 8px; row-gap: 2px; border-bottom: 1px solid var(--comic-gutter); }
    .item .title { font: 600 17px/20px var(--comic-font); }
    .item[aria-selected="true"] {
      box-shadow: inset 4px 0 var(--comic-gold);
      background-image: linear-gradient(112deg, transparent 75%, #ffffff0a 75% 80%, transparent 80%);
    }
    .detail { padding: 0 20px 20px; }
    .detail h1 {
      margin: 0 -20px 16px;
      padding: 16px 20px;
      font-size: clamp(22px, 3vw, 32px);
      background: var(--comic-banner);
      border-bottom: 4px solid var(--comic-gutter);
    }
    .actions button { height: 28px; padding-inline: 8px; }
    .facts { grid-template-columns: 96px minmax(0, 1fr); row-gap: 4px; }
    .facts dt { font: 700 14px/1.2 var(--comic-font); letter-spacing: .06em; text-transform: uppercase; }
    .facts .chip { background: var(--comic-panel); border-radius: 0; }
    .prose h2, .confirm h2 { color: var(--comic-gold); }
    @media (max-width: 719px) {
      .list { border-right-width: 0; border-bottom-width: 4px; }
    }
    @media (max-width: 400px) {
      .facts { grid-template-columns: 1fr; }
    }
`,
  );
}

export function comicPreviewCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    header { border-bottom: 4px solid var(--comic-gutter); background: var(--comic-banner); }
    h1 {
      white-space: normal;
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }
    .button { height: 32px; padding-inline: 16px; }
    .commit { border-radius: 0; }
    .section-label h2 { display: flex; align-items: center; gap: 8px; }
    .section-label h2::after {
      content: "";
      flex: 1;
      height: 4px;
      background: repeating-linear-gradient(-60deg, #364763 0 2px, transparent 2px 5px);
    }
    .summary { border-radius: 0; }
    .summary:not(.empty) {
      border: 2px solid var(--comic-gutter);
      box-shadow: 4px 4px var(--comic-gold);
      font: 700 16px/1.45 var(--comic-lettering-font);
      color: var(--comic-ink);
      background: var(--comic-paper);
    }
    .summary:not(.empty) :is(.caption, .summary-prompt) { font: 12px/1.4 var(--vscode-font-family); color: #475365; }
    .summary:not(.empty) .summary-prompt .codicon { color: #8a4b00; }
    .summary:not(.empty) .link-button { color: #0a4a8a; text-decoration: underline; }
    .summary:not(.empty) :focus-visible { outline-color: var(--comic-ink); }
    .turn { background: var(--comic-panel); padding-inline: 12px; border-bottom-width: 4px; }
    .turn.user .codicon { color: var(--comic-gold); }
    .turn.claude .codicon { color: var(--vscode-charts-blue); }
    .side { background: var(--comic-panel); border-width: 4px; }
    @media (max-width: 520px) {
      header, .main, .side { padding: 16px; }
      .summary-prompt { flex-wrap: wrap; }
    }
`,
  );
}

export function comicSettingsCss(mediaUri: string): string {
  return comicThemeCss(
    mediaUri,
    `
    padding: 16px;
    .layout { grid-template-columns: clamp(96px, 13vw, 120px) minmax(0, 880px); gap: 12px; }
    main { min-width: 0; }
    h1 { margin: 0; padding: 16px 16px 8px; background: var(--comic-banner); }
    .lede { padding: 8px 16px; margin: 0; background: var(--comic-panel); }
    .toc { gap: 4px; top: 16px; }
    .toc a { font: 600 16px/28px var(--comic-font); letter-spacing: .03em; }
    .toc a.active { color: var(--comic-ink); background: var(--comic-gold); border-color: transparent; font-weight: 700; }
    section { padding: 16px; border-top: 4px solid var(--comic-gutter); background: var(--comic-panel); }
    .section-head { flex-wrap: wrap; }
    .section-head h2 { flex: 1 0 max-content; }
    .note { line-height: 1.5; overflow-wrap: anywhere; }
    code { font-family: var(--vscode-editor-font-family); color: var(--vscode-charts-blue); }
    button:not(.icon-button, .link) { font: 700 14px/1.2 var(--comic-font); letter-spacing: .03em; }
    .session-grid, .status-grid { column-gap: 8px; overflow-x: auto; padding: 2px; }
    .session-grid { grid-template-columns: 20px minmax(116px, 1fr) minmax(112px, .85fr) 20px 60px 80px; }
    .status-grid { grid-template-columns: 20px minmax(96px, 1fr) 88px minmax(92px, 1fr) 52px 52px 80px; }
    .session-grid > *, .status-grid > * { min-width: 0; min-height: 36px; }
    .session-grid > .codicon, .status-grid > .codicon { min-height: 0; }
    .session-grid .heading, .status-grid .heading {
      font: 700 14px/1.2 var(--comic-font);
      letter-spacing: .05em;
      text-transform: uppercase;
      color: var(--comic-paper);
    }
    .session-grid .name { font: 600 15px/1.2 var(--comic-font); }
    .session-grid > :has(.name) { flex-wrap: wrap; }
    .session-grid .hex { font-size: 12px; }
    .section-body.off, .grid.off { color: var(--vscode-descriptionForeground); }
    @media (max-width: 619px) {
      padding: 8px;
      section { padding: 12px; }
      /* Keep each seven-cell status in reading order across two lines. */
      .status-grid { grid-template-columns: 20px minmax(0, 1fr) 48px 48px 80px; row-gap: 4px; }
      .status-grid .heading { display: none; }
      .status-grid > span:not(.empty, .status-actions, .heading) {
        flex-direction: column;
        align-items: flex-start;
        gap: 4px;
      }
      .status-grid > span::before { font: 600 14px/1 var(--comic-font); color: var(--vscode-descriptionForeground); }
      .status-grid > :nth-child(7n + 2), .status-grid > :nth-child(7n + 3), .status-grid > :nth-child(7n + 4) { grid-column: span 2; }
      .status-grid > :nth-child(7n + 2)::before { content: "Name"; }
      .status-grid > :nth-child(7n + 3)::before { content: "Color"; }
      .status-grid > :nth-child(7n + 4)::before { content: "Icon"; }
      .status-grid > :nth-child(7n + 5)::before { content: "Badge"; }
      .status-grid > :nth-child(7n + 6)::before { content: "Ask why"; }
      .status-grid .status-actions { align-self: end; min-height: 24px; }
      .status-grid > :nth-child(7n + 2), .status-grid > :nth-child(7n + 3) { margin-top: 8px; border-top: 1px solid var(--comic-rule); padding-top: 8px; }
      .switch { height: auto; min-height: 28px; }
      .general-row, .status-footer { flex-wrap: wrap; }
    }
    @media (max-width: 559px) {
      .session-grid { grid-template-columns: 20px minmax(0, 1fr) 20px 60px 80px; }
      .session-grid .heading { display: none; }
      /* Each sessionRow has six cells. Put the icon preview and name on their own line. */
      .session-grid > :nth-child(6n + 2) { grid-column: span 4; border-top: 1px solid var(--comic-rule); }
      .session-grid > :nth-child(6n + 3) { grid-column: span 2; }
    }
`,
  );
}
