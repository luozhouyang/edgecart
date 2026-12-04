import type { ThemeTemplateKey } from "@edgecart/theme-sdk";
import type { ActiveTheme } from "@edgecart/theme-runtime";

export function readSectionPageSize(
  theme: ActiveTheme,
  templateKey: ThemeTemplateKey,
  sectionType: string,
  fallback = 24
): number {
  const section = theme.templates[templateKey]?.sections.find(
    (entry) => entry.type === sectionType
  );
  const value = section?.settings?.pageSize;
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.min(48, Math.max(1, value));
}
