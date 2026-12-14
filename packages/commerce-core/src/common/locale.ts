/**
 * BCP-47 language tags are stored in their canonical form: a lowercase
 * language, an optional title-case script, a title-case two-letter region (or
 * three-digit UN M.49 code), and lowercase variants. Extensions and
 * private-use subtags are rejected because a store locale is a plain language
 * tag, not a formatting locale with options.
 */
const LOCALE_TAG_PATTERN =
  /^[A-Za-z]{2,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|\d{3}))?(?:-(?:[A-Za-z0-9]{5,8}|\d[A-Za-z0-9]{3}))*$/;

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

/**
 * Canonicalizes the plain `language[-script][-region][-variant...]` shape
 * without `Intl.Locale` (older runtimes and non-ICU workers).
 */
function canonicalizeLocaleTag(tag: string): string {
  const parts = tag.split("-");
  const language = parts[0]!.toLowerCase();
  let index = 1;
  let script: string | undefined;
  let region: string | undefined;
  const variants: string[] = [];

  if (parts[index] && /^[A-Za-z]{4}$/.test(parts[index]!)) {
    script = titleCase(parts[index]!);
    index += 1;
  }
  if (parts[index] && /^(?:[A-Za-z]{2}|\d{3})$/.test(parts[index]!)) {
    region = parts[index]!.toUpperCase();
    index += 1;
  }
  for (; index < parts.length; index += 1) {
    variants.push(parts[index]!.toLowerCase());
  }

  return [language, script, region, ...variants]
    .filter((part): part is string => Boolean(part))
    .join("-");
}

/**
 * Normalizes a store locale code to its canonical BCP-47 form and validates
 * that it is a plain language tag. Returns `null` when the value is not a
 * valid tag, so request schemas can reject it and services can report
 * `invalid_data`.
 *
 * Stored values are not rewritten; this helper only governs newly written
 * store and store-locale rows so existing codes keep working.
 */
export function normalizeLocaleCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 35 || !LOCALE_TAG_PATTERN.test(trimmed)) {
    return null;
  }

  let canonical: string;
  if (typeof Intl !== "undefined" && typeof Intl.Locale === "function") {
    try {
      canonical = new Intl.Locale(trimmed).toString();
    } catch {
      return null;
    }
  } else {
    canonical = canonicalizeLocaleTag(trimmed);
  }

  if (canonical.length > 35 || !LOCALE_TAG_PATTERN.test(canonical)) {
    return null;
  }
  return canonical;
}