export type ThemeKindName = "dark" | "light" | "highContrastDark" | "highContrastLight";

export interface ThemeDetection {
  kind: ThemeKindName;
  // window.autoDetectColorScheme.
  isColorSchemeDetected: boolean;
  // window.autoDetectHighContrast.
  isHighContrastDetected: boolean;
}

const PREFERRED_THEME_SETTINGS: Record<ThemeKindName, string> = {
  dark: "workbench.preferredDarkColorTheme",
  light: "workbench.preferredLightColorTheme",
  highContrastDark: "workbench.preferredHighContrastColorTheme",
  highContrastLight: "workbench.preferredHighContrastLightColorTheme",
};

// While VS Code follows the OS, workbench.colorTheme still holds a value but doesn't name the active theme.
export function activeThemeSetting({ kind, isColorSchemeDetected, isHighContrastDetected }: ThemeDetection): string {
  const isHighContrast = kind === "highContrastDark" || kind === "highContrastLight";
  const isDetected = isHighContrast ? isHighContrastDetected : isColorSchemeDetected;
  return isDetected ? PREFERRED_THEME_SETTINGS[kind] : "workbench.colorTheme";
}
