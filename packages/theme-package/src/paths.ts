export const THEME_ROOT_FILES = new Set([
  "theme.json",
  "preview.png",
  "preview.jpg",
  "preview.jpeg",
  "preview.webp",
  "preview.avif",
  "README.md",
]);

export const THEME_DIRS = new Set([
  "templates",
  "sections",
  "assets",
  "locales",
]);

export const THEME_EXTENSIONS = new Set([
  ".json",
  ".css",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".gif",
  ".woff2",
  ".woff",
  ".ttf",
  ".otf",
  ".txt",
  ".md",
]);

const MAX_PATH_LENGTH = 512;

export function normalizeThemePath(raw: string): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (raw.length > MAX_PATH_LENGTH) return null;
  if (raw.includes("\0") || raw.includes("\\")) return null;
  if (raw.startsWith("/")) return null;
  if (/^[a-zA-Z]:/.test(raw)) return null;

  const normalized = raw.normalize("NFC");
  if (normalized.length > MAX_PATH_LENGTH) return null;

  const segments = normalized.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === ".."
    )
  ) {
    return null;
  }

  const top = segments[0];
  if (segments.length === 1 && !THEME_ROOT_FILES.has(top)) return null;
  if (segments.length > 1 && !THEME_DIRS.has(top)) return null;

  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = last.slice(dot).toLowerCase();
  if (!THEME_EXTENSIONS.has(extension)) return null;

  return normalized;
}
