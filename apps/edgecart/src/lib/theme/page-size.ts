import type { ThemeTemplateKey } from "@edgecart/theme-sdk";
import type { ActiveTheme } from "@edgecart/theme-runtime";

export const DEFAULT_SECTION_PAGE_SIZE = 24;
export const MAX_SECTION_PAGE_SIZE = 48;

/**
 * Normalizes a section's configured page size. The loader and the client
 * section must share this function so SSR initial data is accepted and the
 * client never requests more products than the server prepared.
 */
export function normalizeSectionPageSize(
  value: unknown,
  fallback = DEFAULT_SECTION_PAGE_SIZE
): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.min(MAX_SECTION_PAGE_SIZE, Math.max(1, value));
}

export function readSectionPageSize(
  theme: ActiveTheme,
  templateKey: ThemeTemplateKey,
  sectionType: string,
  fallback = DEFAULT_SECTION_PAGE_SIZE
): number {
  const section = theme.templates[templateKey]?.sections.find(
    (entry) => entry.type === sectionType
  );
  return normalizeSectionPageSize(section?.settings?.pageSize, fallback);
}
