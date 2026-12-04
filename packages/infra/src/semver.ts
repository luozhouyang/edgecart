/**
 * Small, dependency-free SemVer range support.
 *
 * `engines.edgecart` is a compatibility contract, so the manifest parser must
 * reject malformed ranges instead of silently accepting them. This module
 * implements the subset publishers need: exact versions, partial versions,
 * `^`, `~`, comparison operators, `x`/`*` wildcards, hyphen ranges and `||`.
 */

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  build: string | null;
}

interface Comparator {
  operator: ">=" | "<=" | ">" | "<" | "=";
  version: ParsedSemver;
}

interface ComparatorSet {
  comparators: Comparator[];
  /** A comparator that explicitly opts prereleases in for this tuple. */
  prereleaseBase: [number, number, number] | null;
}

const SEMVER_RE =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

function parseIdentifier(value: string): string | number {
  return /^\d+$/.test(value) ? Number.parseInt(value, 10) : value;
}

export function parseSemver(value: string): ParsedSemver | null {
  if (typeof value !== "string") return null;
  const match = SEMVER_RE.exec(value.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] ? match[4].split(".") : [],
    build: match[5] ?? null,
  };
}

export function formatSemver(version: ParsedSemver): string {
  const base = `${version.major}.${version.minor}.${version.patch}`;
  const prerelease =
    version.prerelease.length > 0 ? `-${version.prerelease.join(".")}` : "";
  const build = version.build ? `+${version.build}` : "";
  return `${base}${prerelease}${build}`;
}

function comparePrereleaseIdentifier(
  left: string,
  right: string
): number {
  const leftNumber = /^\d+$/.test(left);
  const rightNumber = /^\d+$/.test(right);
  if (leftNumber && rightNumber) {
    return Number(left) - Number(right);
  }
  if (leftNumber) return -1;
  if (rightNumber) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareSemver(
  left: ParsedSemver,
  right: ParsedSemver
): number {
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const compared = comparePrereleaseIdentifier(a, b);
    if (compared !== 0) return compared;
  }
  return 0;
}

function makeVersion(
  major: number,
  minor: number,
  patch: number,
  prerelease: string[] = []
): ParsedSemver {
  return { major, minor, patch, prerelease, build: null };
}

function isWildcard(value: string | undefined): boolean {
  return value === undefined || value === "x" || value === "X" || value === "*";
}

interface PartialVersion {
  major: number | null;
  minor: number | null;
  patch: number | null;
  prerelease: string[];
}

function parsePartial(value: string): PartialVersion | null {
  const withoutBuild = value.split("+")[0];
  if (withoutBuild === "" || withoutBuild === "*" || withoutBuild === "x" || withoutBuild === "X") {
    return { major: null, minor: null, patch: null, prerelease: [] };
  }
  const [core, prereleasePart] = withoutBuild.split("-");
  const parts = core.split(".");
  if (parts.length > 3) return null;
  const [majorRaw, minorRaw, patchRaw] = parts;
  if (isWildcard(majorRaw) && parts.length > 1) return null;
  const parsePart = (part: string | undefined): number | null | "invalid" => {
    if (isWildcard(part)) return null;
    if (!/^\d+$/.test(part!)) return "invalid";
    const parsed = Number.parseInt(part!, 10);
    return Number.isSafeInteger(parsed) ? parsed : "invalid";
  };
  const major = parsePart(majorRaw);
  const minor = parsePart(minorRaw);
  const patch = parsePart(patchRaw);
  if (major === "invalid" || minor === "invalid" || patch === "invalid") {
    return null;
  }
  if (major === null) {
    return { major: null, minor: null, patch: null, prerelease: [] };
  }
  if (minor === null) {
    return {
      major,
      minor: null,
      patch: null,
      prerelease: prereleasePart ? prereleasePart.split(".") : [],
    };
  }
  if (patch === null) {
    return {
      major,
      minor,
      patch: null,
      prerelease: prereleasePart ? prereleasePart.split(".") : [],
    };
  }
  return {
    major,
    minor,
    patch,
    prerelease: prereleasePart ? prereleasePart.split(".") : [],
  };
}

function lowerBound(partial: PartialVersion): ParsedSemver {
  return makeVersion(
    partial.major ?? 0,
    partial.minor ?? 0,
    partial.patch ?? 0,
    partial.prerelease
  );
}

/** The exclusive upper bound for a partial wildcard, e.g. `1.2` → `1.3.0`. */
function upperBoundExclusive(partial: PartialVersion): ParsedSemver {
  if (partial.major === null) return makeVersion(Number.MAX_SAFE_INTEGER, 0, 0);
  if (partial.minor === null) {
    return makeVersion(partial.major + 1, 0, 0);
  }
  if (partial.patch === null) {
    return makeVersion(partial.major, partial.minor + 1, 0);
  }
  return makeVersion(partial.major, partial.minor, partial.patch + 1);
}

/** The inclusive upper bound for `<=1.2` / hyphen ranges, e.g. `1.2` → `1.2.∞`. */
function upperBoundInclusive(partial: PartialVersion): ParsedSemver {
  if (partial.major === null) return makeVersion(Number.MAX_SAFE_INTEGER, 0, 0);
  if (partial.minor === null) {
    return makeVersion(partial.major, Number.MAX_SAFE_INTEGER, 0);
  }
  if (partial.patch === null) {
    return makeVersion(partial.major, partial.minor, Number.MAX_SAFE_INTEGER);
  }
  return makeVersion(partial.major, partial.minor, partial.patch);
}

function caretUpper(version: ParsedSemver): ParsedSemver {
  if (version.major > 0) return makeVersion(version.major + 1, 0, 0);
  if (version.minor > 0) return makeVersion(0, version.minor + 1, 0);
  return makeVersion(0, 0, version.patch + 1);
}

function tildeUpper(version: ParsedSemver): ParsedSemver {
  if (version.minor === 0 && version.patch === 0) {
    return makeVersion(version.major + 1, 0, 0);
  }
  return makeVersion(version.major, version.minor + 1, 0);
}

function parseComparatorToken(token: string): Comparator[] | null {
  const operatorMatch = /^(>=|<=|>|<|=|\^|~)?\s*(.*)$/.exec(token);
  if (!operatorMatch) return null;
  const operator = operatorMatch[1] ?? "";
  const versionText = operatorMatch[2].trim();
  if (versionText === "") return null;
  const partial = parsePartial(versionText);
  if (!partial) return null;

  if (operator === "^") {
    if (partial.major === null) return [];
    const lower = lowerBound(partial);
    return [
      { operator: ">=", version: lower },
      { operator: "<", version: caretUpper(lower) },
    ];
  }
  if (operator === "~") {
    if (partial.major === null) return [];
    const lower = lowerBound(partial);
    return [
      { operator: ">=", version: lower },
      { operator: "<", version: tildeUpper(lower) },
    ];
  }

  if (partial.major === null) return [];

  if (operator === "" || operator === "=") {
    if (partial.patch !== null) {
      return [{ operator: "=", version: lowerBound(partial) }];
    }
    return [
      { operator: ">=", version: lowerBound(partial) },
      { operator: "<", version: upperBoundExclusive(partial) },
    ];
  }

  if (operator === ">=") {
    return [{ operator: ">=", version: lowerBound(partial) }];
  }
  if (operator === "<") {
    return [{ operator: "<", version: lowerBound(partial) }];
  }
  if (operator === ">") {
    if (partial.patch !== null) {
      return [{ operator: ">", version: lowerBound(partial) }];
    }
    return [{ operator: ">=", version: upperBoundExclusive(partial) }];
  }
  // `<=1.2` includes every 1.2.x release.
  if (partial.patch !== null) {
    return [{ operator: "<=", version: lowerBound(partial) }];
  }
  return [{ operator: "<=", version: upperBoundInclusive(partial) }];
}

function parseComparatorSet(input: string): ComparatorSet | null {
  const trimmed = input.trim();
  if (trimmed === "") return { comparators: [], prereleaseBase: null };

  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
  if (hyphen) {
    const lower = parsePartial(hyphen[1]);
    const upper = parsePartial(hyphen[2]);
    if (!lower || !upper || lower.major === null || upper.major === null) {
      return null;
    }
    return {
      comparators: [
        { operator: ">=", version: lowerBound(lower) },
        { operator: "<=", version: upperBoundInclusive(upper) },
      ],
      prereleaseBase: lower.prerelease.length > 0
        ? [lower.major, lower.minor ?? 0, lower.patch ?? 0]
        : null,
    };
  }

  const comparators: Comparator[] = [];
  let prereleaseBase: [number, number, number] | null = null;
  for (const token of trimmed.split(/\s+/)) {
    const parsed = parseComparatorToken(token);
    if (!parsed) return null;
    for (const comparator of parsed) {
      comparators.push(comparator);
      if (comparator.version.prerelease.length > 0) {
        prereleaseBase = [
          comparator.version.major,
          comparator.version.minor,
          comparator.version.patch,
        ];
      }
    }
  }
  return { comparators, prereleaseBase };
}

function compareWithOperator(
  version: ParsedSemver,
  comparator: Comparator
): boolean {
  const compared = compareSemver(version, comparator.version);
  switch (comparator.operator) {
    case ">=":
      return compared >= 0;
    case "<=":
      return compared <= 0;
    case ">":
      return compared > 0;
    case "<":
      return compared < 0;
    case "=":
      return compared === 0;
  }
}

function setSatisfies(version: ParsedSemver, set: ComparatorSet): boolean {
  for (const comparator of set.comparators) {
    if (!compareWithOperator(version, comparator)) return false;
  }
  if (version.prerelease.length === 0) return true;
  if (!set.prereleaseBase) return false;
  return (
    version.major === set.prereleaseBase[0] &&
    version.minor === set.prereleaseBase[1] &&
    version.patch === set.prereleaseBase[2]
  );
}

export function isValidSemverRange(range: string): boolean {
  if (typeof range !== "string") return false;
  const trimmed = range.trim();
  if (trimmed === "") return false;
  return trimmed.split("||").every((part) => parseComparatorSet(part) !== null);
}

export function satisfiesSemverRange(
  version: string | ParsedSemver,
  range: string
): boolean {
  const parsed = typeof version === "string" ? parseSemver(version) : version;
  if (!parsed || !isValidSemverRange(range)) return false;
  return range
    .trim()
    .split("||")
    .some((part) => {
      const set = parseComparatorSet(part);
      return set !== null && setSatisfies(parsed, set);
    });
}

/** Convenience alias used by manifest compatibility checks. */
export function satisfiesRange(version: string, range: string): boolean {
  return satisfiesSemverRange(version, range);
}
