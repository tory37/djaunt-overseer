import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../..");
const UI_THEME_BY_TYPE: Record<string, string> = { dark: "vs-dark", light: "vs" };

interface RegisteredTheme {
  label: string;
  uiTheme: string;
  path: string;
}

function readJson(relativePath: string) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relativePath), "utf8"));
}

describe("color theme registration", () => {
  it("registers every generated theme with its own name and type", () => {
    const generatedThemes = fs.readdirSync(path.join(REPO_ROOT, "themes"))
      .filter((fileName) => fileName.endsWith("-color-theme.json"))
      .map((fileName) => {
        const { name, type } = readJson(`themes/${fileName}`);
        return { label: name, uiTheme: UI_THEME_BY_TYPE[type], path: `./themes/${fileName}` };
      });
    const registeredThemes: RegisteredTheme[] = readJson("package.json").contributes.themes;
    const byPath = (first: RegisteredTheme, second: RegisteredTheme) => first.path.localeCompare(second.path);

    expect([...registeredThemes].sort(byPath)).toEqual(generatedThemes.sort(byPath));
  });
});
