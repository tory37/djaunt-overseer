import * as fs from "fs";
import { describe, expect, it } from "vitest";
import { activeThemeSetting } from "../../src/activeTheme";
import { THEME_TAB_SPOTLIGHT } from "../../src/themeTabSpotlight";

describe("activeThemeSetting", () => {
  it("reads the plain theme setting when VS Code doesn't follow the OS", () => {
    expect(activeThemeSetting({ kind: "dark", isColorSchemeDetected: false, isHighContrastDetected: true })).toBe("workbench.colorTheme");
    expect(activeThemeSetting({ kind: "highContrastDark", isColorSchemeDetected: true, isHighContrastDetected: false })).toBe("workbench.colorTheme");
  });

  it("reads the preferred theme for the kind when VS Code follows the OS", () => {
    const detected = { isColorSchemeDetected: true, isHighContrastDetected: true };
    expect(activeThemeSetting({ kind: "dark", ...detected })).toBe("workbench.preferredDarkColorTheme");
    expect(activeThemeSetting({ kind: "light", ...detected })).toBe("workbench.preferredLightColorTheme");
    expect(activeThemeSetting({ kind: "highContrastDark", ...detected })).toBe("workbench.preferredHighContrastColorTheme");
    expect(activeThemeSetting({ kind: "highContrastLight", ...detected })).toBe("workbench.preferredHighContrastLightColorTheme");
  });
});

describe("the default theme", () => {
  it("names a theme the extension contributes and has spotlight colors for", () => {
    const { contributes } = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const defaultTheme: string = contributes.configurationDefaults["workbench.colorTheme"];
    expect(contributes.themes.map((theme: { label: string }) => theme.label)).toContain(defaultTheme);
    expect(THEME_TAB_SPOTLIGHT).toHaveProperty([defaultTheme]);
  });
});
