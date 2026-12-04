import type { ThemeValidationIssue } from "./types";

const EXTERNAL = /^(?:https?:)?\/\//i;
const ANY_EXTERNAL = /(?:https?:|\/\/)/i;
const DANGEROUS_PROPERTY =
  /(?:expression\s*\(|behavior\s*:|-moz-binding|javascript:|vbscript:)/i;
const DATA_HTML = /data\s*:\s*text\/html/i;
const IMAGE_SET = /\bimage-set\s*\(/i;
const IMPORT = /@import\b[^;]*/gi;
const URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const IDENTIFIER =
  /@?-?(?:[a-zA-Z0-9_-]|\\(?:[0-9a-fA-F]{1,6}\s?|[^\r\n\f]))+/g;
const ESCAPED_KEYWORDS = new Set([
  "url",
  "import",
  "image-set",
  "javascript",
  "vbscript",
  "expression",
  "behavior",
  "-moz-binding",
  "data",
  "http",
  "https",
]);
const MAX_CSS_BYTES = 512 * 1024;

function decodeCssEscapes(value: string): string {
  return value.replace(
    /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f]))/g,
    (_match, hex: string | undefined, char: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : "\uFFFD";
      }
      return char ?? "";
    }
  );
}

function hasEscapedResourceIdentifier(css: string): boolean {
  if (!css.includes("\\")) return false;
  for (const match of css.matchAll(IDENTIFIER)) {
    const token = match[0];
    if (!token.includes("\\")) continue;
    const decoded = decodeCssEscapes(token)
      .replace(/^@/, "")
      .toLowerCase();
    if (ESCAPED_KEYWORDS.has(decoded)) return true;
  }
  return false;
}

function resolveRelative(cssPath: string, reference: string): string | null {
  if (
    reference.startsWith("/") ||
    EXTERNAL.test(reference) ||
    reference.startsWith("data:")
  ) {
    return null;
  }
  const base = cssPath.split("/").slice(0, -1);
  for (const segment of reference.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (base.length === 0) return null;
      base.pop();
    } else {
      base.push(segment);
    }
  }
  return base.join("/");
}

export function scanThemeCss(
  path: string,
  css: string,
  files: ReadonlySet<string>
): ThemeValidationIssue[] {
  const issues: ThemeValidationIssue[] = [];
  let externalReported = false;
  if (new TextEncoder().encode(css).byteLength > MAX_CSS_BYTES) {
    issues.push({
      severity: "error",
      code: "CSS_TOO_LARGE",
      path,
      message: "Theme CSS exceeds 512 KiB",
    });
  }
  if (DANGEROUS_PROPERTY.test(css)) {
    issues.push({
      severity: "error",
      code: "CSS_DANGEROUS_PROPERTY",
      path,
      message: "Theme CSS contains a dangerous construct",
    });
  }
  if (DATA_HTML.test(css)) {
    issues.push({
      severity: "error",
      code: "CSS_DANGEROUS_PROPERTY",
      path,
      message: "data:text/html resources are not allowed in theme CSS",
    });
  }
  if (hasEscapedResourceIdentifier(css)) {
    issues.push({
      severity: "error",
      code: "CSS_ESCAPED_IDENTIFIER",
      path,
      message: "CSS escape sequences may not disguise resource identifiers",
    });
  }
  for (const match of css.matchAll(IMPORT)) {
    if (
      EXTERNAL.test(match[0]) ||
      /url\(\s*['"]?(?:https?:)?\/\//i.test(match[0])
    ) {
      externalReported = true;
      issues.push({
        severity: "error",
        code: "CSS_EXTERNAL_IMPORT",
        path,
        message: "External @import is not allowed",
      });
    } else {
      issues.push({
        severity: "error",
        code: "CSS_IMPORT",
        path,
        message: "@import is not allowed in theme CSS v1",
      });
    }
  }
  for (const match of css.matchAll(URL)) {
    const reference = match[2].trim().split(/[?#]/)[0];
    if (EXTERNAL.test(reference)) {
      externalReported = true;
      issues.push({
        severity: "error",
        code: "CSS_EXTERNAL_URL",
        path,
        message: `External url() is not allowed: ${reference}`,
      });
      continue;
    }
    if (DATA_HTML.test(reference)) {
      issues.push({
        severity: "error",
        code: "CSS_DANGEROUS_PROPERTY",
        path,
        message: "data:text/html resources are not allowed in theme CSS",
      });
      continue;
    }
    if (reference.startsWith("data:")) continue;
    const resolved = resolveRelative(path, reference);
    if (!resolved || !files.has(resolved)) {
      issues.push({
        severity: "error",
        code: "CSS_MISSING_ASSET",
        path,
        message: `Missing or unsafe asset reference: ${reference}`,
      });
    }
  }
  if (IMAGE_SET.test(css)) {
    externalReported = true;
    issues.push({
      severity: "error",
      code: "CSS_EXTERNAL_URL",
      path,
      message: "image-set() resource references are not allowed",
    });
  }
  if (!externalReported && ANY_EXTERNAL.test(css)) {
    issues.push({
      severity: "error",
      code: "CSS_EXTERNAL_URL",
      path,
      message: "Theme CSS may not reference external resources",
    });
  }
  return issues;
}
