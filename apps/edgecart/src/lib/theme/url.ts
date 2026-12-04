const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const RELATIVE_PATH = /^\/[^\s\\]*$/;
const ABSOLUTE_PATH_ONLY = /^\/(?!\/)/;
const THEME_ASSET_PATH = /^(?!\/)(?!\\)[^\s\\]+$/;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || CONTROL_CHARACTERS.test(trimmed)) return null;
  return trimmed;
}

/**
 * Allows only navigation targets a declarative theme may safely emit:
 * root-relative paths, fragment links, `mailto:` and absolute `https:` URLs.
 * Protocol-relative, `javascript:`, `data:`, `http:` and bare relative values
 * are rejected so a theme cannot smuggle script or mixed-content URLs.
 */
export function sanitizeThemeUrl(value: unknown): string | null {
  const trimmed = asTrimmedString(value);
  if (!trimmed) return null;

  if (trimmed.startsWith("#")) {
    return trimmed;
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("mailto:") || lower.startsWith("https:")) {
    return trimmed;
  }

  if (trimmed.startsWith("/")) {
    if (!ABSOLUTE_PATH_ONLY.test(trimmed)) return null;
    if (!RELATIVE_PATH.test(trimmed)) return null;
    return trimmed;
  }

  return null;
}

/**
 * Resolves an image setting to a safe URL. Absolute `https:` URLs and
 * root-relative paths are returned unchanged. Plain relative paths are theme
 * assets handled by the host's `assetUrl` resolver; unsafe schemes and path
 * traversal are rejected.
 */
export function resolveThemeImageUrl(
  value: unknown,
  assetUrl: (path: string) => string
): string | null {
  const safe = sanitizeThemeUrl(value);
  if (safe) return safe;

  const trimmed = asTrimmedString(value);
  if (!trimmed) return null;
  if (!THEME_ASSET_PATH.test(trimmed) || URL_SCHEME.test(trimmed)) return null;

  const segments = trimmed.replace(/^\.\//, "").split("/");
  if (segments.some((segment) => segment === ".." || segment === ".")) {
    return null;
  }
  if (segments.some((segment) => segment === "")) return null;

  return assetUrl(segments.join("/"));
}
