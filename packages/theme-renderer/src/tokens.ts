import {
  themeSettingsToCssVars,
  type ThemeSettingField,
} from "@edgecart/theme-sdk";

export function resolveThemeCssVars(
  schema: ThemeSettingField[],
  values: Record<string, unknown>
): Record<string, string> {
  return themeSettingsToCssVars(schema, values);
}
