import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import {
  comicConnectCss,
  comicConversationCss,
  comicHistoryCss,
  comicJiraCss,
  comicPreviewCss,
  comicSessionCss,
  comicSettingsCss,
  comicUsageCss,
} from "../../src/comicWebviewStyles";

const REPO_ROOT = path.resolve(__dirname, "../..");
const MEDIA_URI = "media:";

function topLevelSelectors(css: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let pendingText = "";
  for (const character of css) {
    if (character === "{") {
      if (depth === 0) {
        selectors.push(pendingText.trim());
      }
      depth++;
      pendingText = "";
    } else if (character === "}") {
      depth--;
      pendingText = "";
    } else {
      pendingText += character;
    }
  }
  expect(depth).toBe(0);
  return selectors;
}

describe.each([
  ["Session", comicSessionCss],
  ["Connect", comicConnectCss],
  ["Usage", comicUsageCss],
  ["Conversation", comicConversationCss],
  ["Jira", comicJiraCss],
  ["History", comicHistoryCss],
  ["Session preview", comicPreviewCss],
  ["Settings", comicSettingsCss],
])("comic %s styles", (_viewName, comicCss) => {
  it("styles nothing outside the Overseer Comic theme", () => {
    const { themes } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).contributes;
    const styledSelectors = topLevelSelectors(comicCss(MEDIA_URI)).filter((selector) => selector !== "@font-face");
    expect(themes.map((theme: { label: string }) => theme.label)).toContain("Overseer Comic");
    expect(styledSelectors).toEqual(['body[data-vscode-theme-id="Overseer Comic"]']);
  });

  it("points only at files that ship in media/", () => {
    const assetPaths = [...comicCss(MEDIA_URI).matchAll(/url\("media:\/([^"]+)"\)/g)].map(([, assetPath]) => assetPath);
    expect(assetPaths.length).toBeGreaterThan(0);
    expect(assetPaths.filter((assetPath) => !fs.existsSync(path.join(REPO_ROOT, "media", assetPath)))).toEqual([]);
  });
});
