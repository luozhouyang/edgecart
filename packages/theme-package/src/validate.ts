import {
  computeThemeManifestHash,
  computeThemeTrustHash,
  parseThemeManifest,
  parseThemeTemplate,
  type ThemeManifest,
  type ThemeTemplate,
  type ThemeTemplateKey,
} from "@edgecart/theme-sdk";
import { computeThemeContentHash } from "./content-hash";
import { scanThemeCss } from "./css";
import { THEME_PACKAGE_LIMITS } from "./limits";
import { normalizeThemePath } from "./paths";
import type {
  ThemePackageFile,
  ThemeValidateOptions,
  ThemeValidationIssue,
  ThemeValidationReport,
} from "./types";

function emptySummary(files: number, bytes: number): ThemeValidationReport["summary"] {
  return { files, bytes, templates: 0, sections: 0, assets: 0 };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function validateThemePackage(
  files: readonly ThemePackageFile[],
  options: ThemeValidateOptions = {}
): Promise<ThemeValidationReport> {
  const issues: ThemeValidationIssue[] = [];
  const map = new Map<string, ThemePackageFile>();
  let bytes = 0;

  if (files.length > THEME_PACKAGE_LIMITS.maxFiles) {
    issues.push({
      severity: "error",
      code: "TOO_MANY_FILES",
      message: `Theme package has more than ${THEME_PACKAGE_LIMITS.maxFiles} files`,
    });
  }

  for (const file of files) {
    if (file.bytes.byteLength > THEME_PACKAGE_LIMITS.maxFileBytes) {
      issues.push({
        severity: "error",
        code: "FILE_TOO_LARGE",
        path: file.path,
        message: "File exceeds 2 MiB",
      });
      continue;
    }
    if (file.path.toLowerCase().endsWith(".js")) {
      issues.push({
        severity: "error",
        code: "DISALLOWED_FILE",
        path: file.path,
        message: "JavaScript is not allowed in theme v1",
      });
      continue;
    }
    const normalized = normalizeThemePath(file.path);
    if (!normalized) {
      issues.push({
        severity: "error",
        code: "UNSAFE_PATH",
        path: file.path,
        message: "Unsafe or unsupported path",
      });
      continue;
    }
    const key = normalized.toLowerCase();
    if (map.has(key)) {
      issues.push({
        severity: "error",
        code: "DUPLICATE_PATH",
        path: normalized,
        message: "Duplicate path",
      });
      continue;
    }
    map.set(key, { path: normalized, bytes: file.bytes });
    bytes += file.bytes.byteLength;
  }

  if (bytes > THEME_PACKAGE_LIMITS.maxUncompressedBytes) {
    issues.push({
      severity: "error",
      code: "PACKAGE_TOO_LARGE",
      message: "Theme package exceeds 50 MiB",
    });
  }

  const get = (path: string) => map.get(path.toLowerCase());

  const themeFile = get("theme.json");
  if (!themeFile) {
    issues.push({
      severity: "error",
      code: "MISSING_MANIFEST",
      path: "theme.json",
      message: "theme.json is required",
    });
    return {
      ok: false,
      issues,
      summary: emptySummary(files.length, bytes),
    };
  }

  if (themeFile.bytes.byteLength > THEME_PACKAGE_LIMITS.maxManifestBytes) {
    issues.push({
      severity: "error",
      code: "MANIFEST_TOO_LARGE",
      path: "theme.json",
      message: "theme.json exceeds 256 KiB",
    });
    return {
      ok: false,
      issues,
      summary: emptySummary(files.length, bytes),
    };
  }

  let manifest: ThemeManifest;
  try {
    manifest = parseThemeManifest(
      JSON.parse(new TextDecoder().decode(themeFile.bytes))
    );
  } catch (error) {
    issues.push({
      severity: "error",
      code: "INVALID_MANIFEST",
      path: "theme.json",
      message: errorMessage(error),
    });
    return {
      ok: false,
      issues,
      summary: emptySummary(files.length, bytes),
    };
  }

  if (manifest.extends) {
    issues.push({
      severity: "error",
      code: "THEME_INHERITANCE_UNSUPPORTED",
      path: "theme.json",
      message:
        "Theme inheritance is not supported yet. Remove extends and ship complete templates/settings.",
    });
  }

  const cssFile = get(manifest.assets.css);
  if (!cssFile) {
    issues.push({
      severity: "error",
      code: "MISSING_CSS",
      path: manifest.assets.css,
      message: "Theme CSS is required",
    });
  } else {
    issues.push(
      ...scanThemeCss(
        cssFile.path,
        new TextDecoder().decode(cssFile.bytes),
        new Set([...map.values()].map((file) => file.path))
      )
    );
  }

  const templates: Partial<Record<ThemeTemplateKey, ThemeTemplate>> = {};
  let sectionCount = 0;

  for (const key of manifest.templates) {
    const path = `templates/${key}.json`;
    const file = get(path);
    if (!file) {
      issues.push({
        severity: "error",
        code: "MISSING_TEMPLATE",
        path,
        message: `Missing template ${key}`,
      });
      continue;
    }
    try {
      const template = parseThemeTemplate(
        key,
        JSON.parse(new TextDecoder().decode(file.bytes))
      );
      for (const section of template.sections) {
        sectionCount += 1;
        if (
          options.knownSectionTypes &&
          !options.knownSectionTypes.includes(section.type)
        ) {
          issues.push({
            severity: "error",
            code: "UNKNOWN_SECTION",
            path,
            message: `Unknown section ${section.type}`,
          });
        }
        if (section.type === "plugin-slot" && options.knownSlots) {
          const slot = section.settings?.slot;
          if (
            typeof slot !== "string" ||
            !options.knownSlots.includes(slot)
          ) {
            issues.push({
              severity: "error",
              code: "UNKNOWN_SLOT",
              path,
              message: `Unknown plugin slot ${String(slot)}`,
            });
          }
        }
      }
      templates[key] = template;
    } catch (error) {
      issues.push({
        severity: "error",
        code: "INVALID_TEMPLATE",
        path,
        message: errorMessage(error),
      });
    }
  }

  const hashes = {
    manifest: await computeThemeManifestHash(manifest),
    trust: await computeThemeTrustHash(manifest),
    content: await computeThemeContentHash([...map.values()]),
  };
  const hasErrors = issues.some((issue) => issue.severity === "error");

  return {
    ok: !hasErrors,
    issues,
    ...(hasErrors ? {} : { manifest, templates, hashes }),
    summary: {
      files: map.size,
      bytes,
      templates: Object.keys(templates).length,
      sections: sectionCount,
      assets: [...map.keys()].filter((path) => path.startsWith("assets/"))
        .length,
    },
  };
}
