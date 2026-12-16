import * as vscode from "vscode";
import { activeThemeSetting, ThemeKindName } from "./activeTheme";

const KIND_NAMES: Record<vscode.ColorThemeKind, ThemeKindName> = {
  [vscode.ColorThemeKind.Dark]: "dark",
  [vscode.ColorThemeKind.Light]: "light",
  [vscode.ColorThemeKind.HighContrast]: "highContrastDark",
  [vscode.ColorThemeKind.HighContrastLight]: "highContrastLight",
};

export function activeThemeName(): string | undefined {
  const configuration = vscode.workspace.getConfiguration();
  return configuration.get<string>(
    activeThemeSetting({
      kind: KIND_NAMES[vscode.window.activeColorTheme.kind],
      isColorSchemeDetected: configuration.get<boolean>("window.autoDetectColorScheme", false),
      isHighContrastDetected: configuration.get<boolean>("window.autoDetectHighContrast", true),
    }),
  );
}
