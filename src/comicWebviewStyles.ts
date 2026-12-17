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

// Goes after a view's own styles, so equal selectors resolve to the comic look. Other themes match none of it.
export function comicSessionCss(mediaUri: string): string {
  return `
  ${comicFontFaces(mediaUri)}
  ${COMIC_THEME_BODY} {
    --comic-font: "Overseer Condensed", "Segoe UI", sans-serif;
    --comic-display-font: "Overseer Display", Impact, sans-serif;
    --comic-lettering-font: "Overseer Lettering", "Comic Sans MS", sans-serif;
    --comic-gutter: var(--vscode-modernUI-shellBackground);
    --comic-panel: var(--vscode-sideBar-background);
    --comic-sky: #0c1622;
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
    .kind-badge, .icon-button, .rename-input, .menu { border-radius: 0; }
    .empty { margin: var(--s4); border: 1px solid var(--vscode-widget-border); background: var(--comic-panel); }
    .empty .lead { font: 400 18px/1.2 var(--comic-display-font); letter-spacing: 0.03em; }
  }
`;
}
