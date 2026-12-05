import { THEME_PAGE_TYPES, type ThemeManifest } from "@edgecart/theme-sdk";
import type { ThemeValidationIssue } from "@edgecart/theme-package";

/**
 * Opens the preview tab synchronously inside the click handler so popup
 * blockers allow it, then detaches the opener for reverse-tabnabbing safety.
 * The caller navigates the returned window after the token request resolves.
 */
export function openPreviewPopup(): Window | null {
  if (typeof window === "undefined") return null;
  const popup = window.open("", "_blank");
  if (!popup) return null;
  popup.opener = null;
  return popup;
}

/**
 * Remount editors only when the underlying release changes. Saves bump
 * `updatedAt`, so keying on it would discard unsaved work in the other panel.
 */
export function themeEditorKey(installation: {
  id: string;
  releaseId: string;
}): string {
  return `${installation.id}:${installation.releaseId}`;
}

/**
 * Returns human-readable warnings about manifest features the current runtime
 * ignores, so the admin can explain why a theme behaves unexpectedly.
 */
export function themeCompatibilityWarnings(
  manifest: ThemeManifest | null | undefined
): string[] {
  if (!manifest) return [];
  const warnings: string[] = [];
  if (manifest.extends) {
    warnings.push(
      'This theme declares "extends"; inheritance is not supported and is ignored.'
    );
  }
  return warnings;
}

/**
 * Groups validation issues by the package path they belong to. Issues that do
 * not name a path are grouped under the synthetic `theme` key so the admin can
 * still show them prominently.
 */
export function groupThemeIssues(
  issues: readonly ThemeValidationIssue[]
): Record<string, ThemeValidationIssue[]> {
  const grouped: Record<string, ThemeValidationIssue[]> = {};
  for (const issue of issues) {
    const key = issue.path ?? "theme";
    (grouped[key] ??= []).push(issue);
  }
  return grouped;
}

export const THEME_TEMPLATE_EDITOR_KEYS = [
  ...THEME_PAGE_TYPES,
  "layout",
] as const;

export type ThemeTemplateEditorKey =
  (typeof THEME_TEMPLATE_EDITOR_KEYS)[number];

export interface ThemeTemplateSectionSummary {
  id: string;
  type: string;
  zone: string;
}

export interface ThemeTemplateSummary {
  key: ThemeTemplateEditorKey;
  source: "draft" | "override" | "release" | "none";
  sections: ThemeTemplateSectionSummary[];
  value: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the sections the admin lists for a template, ignoring malformed data. */
export function summarizeThemeSections(
  value: unknown
): ThemeTemplateSectionSummary[] {
  if (!isRecord(value) || !Array.isArray(value.sections)) return [];
  const sections: ThemeTemplateSectionSummary[] = [];
  for (const entry of value.sections) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== "string" || typeof entry.type !== "string") {
      continue;
    }
    sections.push({
      id: entry.id,
      type: entry.type,
      zone: typeof entry.zone === "string" ? entry.zone : "header",
    });
  }
  return sections;
}

/**
 * Builds the template list shown in the admin. Draft overrides win over
 * published overrides, which win over the release template, so editors start
 * from what the preview currently renders.
 */
export function themeTemplateSummaries(
  releaseTemplates: Record<string, unknown> | null | undefined,
  overrides: Record<string, unknown> | null | undefined,
  draftOverrides: Record<string, unknown> | null | undefined = null
): ThemeTemplateSummary[] {
  return THEME_TEMPLATE_EDITOR_KEYS.map((key) => {
    const draft = isRecord(draftOverrides) ? draftOverrides[key] : undefined;
    const override = isRecord(overrides) ? overrides[key] : undefined;
    const base = isRecord(releaseTemplates) ? releaseTemplates[key] : undefined;
    const value = draft ?? override ?? base ?? { key, sections: [] };
    return {
      key,
      source:
        draft !== undefined
          ? "draft"
          : override !== undefined
            ? "override"
            : base !== undefined
              ? "release"
              : "none",
      sections: summarizeThemeSections(value),
      value,
    };
  });
}

export interface ThemeTemplateSavePlanInput {
  keys: readonly string[];
  drafts: Record<string, string>;
  initialDrafts: Record<string, string>;
  draftKeys?: readonly string[];
  mode: "draft" | "publish";
}

/**
 * Keys whose editor content should be sent for the given save mode.
 * Draft mode sends only changed keys. Publish sends changed keys plus every
 * existing draft key, because publishing intentionally promotes drafts.
 */
export function themeTemplateSaveKeys(
  input: ThemeTemplateSavePlanInput
): string[] {
  const draftKeys = new Set(input.draftKeys ?? []);
  return input.keys.filter((key) => {
    const changed =
      (input.drafts[key] ?? "") !== (input.initialDrafts[key] ?? "");
    return changed || (input.mode === "publish" && draftKeys.has(key));
  });
}

export function themeTemplateDraft(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export type ParsedTemplateDraft =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

export function parseTemplateDraft(text: string): ParsedTemplateDraft {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "Template must be valid JSON." };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: "Template must be a JSON object." };
  }
  if (!Array.isArray(parsed.sections)) {
    return {
      ok: false,
      error: 'Template must include a "sections" array.',
    };
  }
  return { ok: true, value: parsed };
}
