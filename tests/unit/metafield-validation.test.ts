import { expect, test } from "vitest";
import {
  METAFIELD_OWNER_TYPES as CONTRACT_METAFIELD_OWNER_TYPES,
  METAFIELD_STOREFRONT_VISIBILITIES as CONTRACT_METAFIELD_STOREFRONT_VISIBILITIES,
  METAFIELD_TYPES as CONTRACT_METAFIELD_TYPES,
} from "../../packages/contract/src/index.ts";
import {
  MAX_METAFIELD_JSON_BYTES,
  MAX_METAFIELD_VALUE_BYTES,
  METAFIELD_OWNER_TYPES,
  METAFIELD_PUBLIC_OWNER_TYPES,
  METAFIELD_STOREFRONT_VISIBILITIES,
  METAFIELD_TYPES,
  normalizeMetafieldValue,
  validateMetafieldValue,
} from "../../packages/commerce/src/index.ts";

test("exposes all metafield types", () => {
  expect(METAFIELD_TYPES).toEqual([
    "single_line_text",
    "multi_line_text",
    "integer",
    "decimal",
    "boolean",
    "date",
    "date_time",
    "url",
    "json",
    "list.single_line_text",
    "list.integer",
    "list.decimal",
  ]);
});

test("contract metafield enums match commerce validation runtime lists", () => {
  expect([...CONTRACT_METAFIELD_TYPES]).toEqual([...METAFIELD_TYPES]);
  expect([...CONTRACT_METAFIELD_OWNER_TYPES]).toEqual([...METAFIELD_OWNER_TYPES]);
  expect([...CONTRACT_METAFIELD_STOREFRONT_VISIBILITIES]).toEqual([
    ...METAFIELD_STOREFRONT_VISIBILITIES,
  ]);
  expect(
    METAFIELD_PUBLIC_OWNER_TYPES.every((ownerType) =>
      (CONTRACT_METAFIELD_OWNER_TYPES as readonly string[]).includes(ownerType)
    )
  ).toBe(true);
});

test("validates text length and integer ranges", () => {
  expect(validateMetafieldValue("single_line_text", { maxLength: 5 }, "hello").ok).toBe(true);
  expect(validateMetafieldValue("single_line_text", { maxLength: 5 }, "toolong").ok).toBe(false);
  expect(validateMetafieldValue("integer", { min: 1, max: 10 }, 5).ok).toBe(true);
  expect(validateMetafieldValue("integer", { min: 1, max: 10 }, 11).ok).toBe(false);
});

test("validates lists and rejects wrong types", () => {
  expect(validateMetafieldValue("list.integer", { maxItems: 2 }, [1, 2]).ok).toBe(true);
  expect(validateMetafieldValue("list.integer", { maxItems: 2 }, [1, 2, 3]).ok).toBe(false);
  expect(validateMetafieldValue("boolean", {}, "true").ok).toBe(false);
});

test("single_line_text validates minLength, choices, regex and rejects newlines and non-strings", () => {
  expect(validateMetafieldValue("single_line_text", { minLength: 2 }, "ab").ok).toBe(true);
  expect(validateMetafieldValue("single_line_text", { minLength: 2 }, "a").ok).toBe(false);
  expect(validateMetafieldValue("single_line_text", { choices: ["red", "blue"] }, "red").ok).toBe(true);
  expect(validateMetafieldValue("single_line_text", { choices: ["red", "blue"] }, "green").ok).toBe(false);
  expect(validateMetafieldValue("single_line_text", { regex: "^[a-z]+$" }, "abc").ok).toBe(true);
  expect(validateMetafieldValue("single_line_text", { regex: "^[a-z]+$" }, "ABC").ok).toBe(false);
  expect(validateMetafieldValue("single_line_text", { regex: "(" }, "abc").ok).toBe(false);
  expect(validateMetafieldValue("single_line_text", {}, 123).ok).toBe(false);
  expect(validateMetafieldValue("single_line_text", {}, null).ok).toBe(false);
  expect(normalizeMetafieldValue("single_line_text", "  hello\r\nworld  ")).toBe("hello world");
  expect(validateMetafieldValue("single_line_text", {}, "a\nb").ok).toBe(true);
});

test("multi_line_text preserves newlines and validates bounds", () => {
  expect(validateMetafieldValue("multi_line_text", { maxLength: 20 }, "line1\nline2").ok).toBe(true);
  expect(validateMetafieldValue("multi_line_text", { maxLength: 5 }, "line1\nline2").ok).toBe(false);
  expect(normalizeMetafieldValue("multi_line_text", "a\r\nb\rc")).toBe("a\nb\nc");
  expect(validateMetafieldValue("multi_line_text", {}, ["a"]).ok).toBe(false);
});

test("integer and decimal reject NaN, infinities, wrong types and non-integers", () => {
  expect(validateMetafieldValue("integer", {}, 0).ok).toBe(true);
  expect(validateMetafieldValue("integer", {}, -3).ok).toBe(true);
  expect(validateMetafieldValue("integer", {}, 1.5).ok).toBe(false);
  expect(validateMetafieldValue("integer", {}, Number.NaN).ok).toBe(false);
  expect(validateMetafieldValue("integer", {}, Number.POSITIVE_INFINITY).ok).toBe(false);
  expect(validateMetafieldValue("integer", {}, "5").ok).toBe(false);
  expect(validateMetafieldValue("integer", { min: 0 }, -1).ok).toBe(false);
  expect(validateMetafieldValue("decimal", { min: 0.5, max: 2.5 }, 1.25).ok).toBe(true);
  expect(validateMetafieldValue("decimal", { max: 2.5 }, 2.51).ok).toBe(false);
  expect(validateMetafieldValue("decimal", {}, 1).ok).toBe(true);
  expect(validateMetafieldValue("decimal", {}, Number.NaN).ok).toBe(false);
  expect(validateMetafieldValue("decimal", {}, Number.NEGATIVE_INFINITY).ok).toBe(false);
  expect(validateMetafieldValue("decimal", {}, "1.5").ok).toBe(false);
});

test("boolean only accepts booleans", () => {
  expect(validateMetafieldValue("boolean", {}, true).ok).toBe(true);
  expect(validateMetafieldValue("boolean", {}, false).ok).toBe(true);
  expect(validateMetafieldValue("boolean", {}, 0).ok).toBe(false);
  expect(validateMetafieldValue("boolean", {}, "true").ok).toBe(false);
});

test("date and date_time validate format and real calendar dates", () => {
  expect(validateMetafieldValue("date", {}, "2026-12-15").ok).toBe(true);
  expect(validateMetafieldValue("date", {}, "2026-2-5").ok).toBe(false);
  expect(validateMetafieldValue("date", {}, "2026-02-30").ok).toBe(false);
  expect(validateMetafieldValue("date", {}, "2026-13-01").ok).toBe(false);
  expect(validateMetafieldValue("date", {}, 20261215).ok).toBe(false);
  expect(validateMetafieldValue("date_time", {}, "2026-12-15T10:30:00Z").ok).toBe(true);
  expect(validateMetafieldValue("date_time", {}, "2026-12-15T10:30:00.123+02:00").ok).toBe(true);
  expect(validateMetafieldValue("date_time", {}, "2026-12-15T10:30Z").ok).toBe(true);
  expect(validateMetafieldValue("date_time", {}, "2026-12-15 10:30:00").ok).toBe(false);
  expect(validateMetafieldValue("date_time", {}, "2026-12-15").ok).toBe(false);
  expect(validateMetafieldValue("date_time", {}, "2026-12-15T25:00:00Z").ok).toBe(false);
  expect(validateMetafieldValue("date_time", {}, "2026-02-30T10:00:00Z").ok).toBe(false);
  expect(validateMetafieldValue("date_time", {}, "not a date").ok).toBe(false);
  expect(validateMetafieldValue("date_time", {}, 123).ok).toBe(false);
});

test("url accepts only valid http(s) URLs", () => {
  expect(validateMetafieldValue("url", {}, "https://example.com/path").ok).toBe(true);
  expect(validateMetafieldValue("url", {}, "http://example.com").ok).toBe(true);
  expect(validateMetafieldValue("url", {}, "ftp://example.com").ok).toBe(false);
  expect(validateMetafieldValue("url", {}, "not-a-url").ok).toBe(false);
  expect(validateMetafieldValue("url", {}, "https://example.com/a b").ok).toBe(false);
  expect(validateMetafieldValue("url", {}, "javascript:alert(1)").ok).toBe(false);
  expect(validateMetafieldValue("url", {}, 42).ok).toBe(false);
});

test("json validates serializable values, depth and size", () => {
  expect(validateMetafieldValue("json", {}, { a: 1, b: [true, null, "x"] }).ok).toBe(true);
  expect(validateMetafieldValue("json", {}, null).ok).toBe(true);
  expect(validateMetafieldValue("json", {}, { bad: Number.NaN }).ok).toBe(false);
  expect(validateMetafieldValue("json", {}, { bad: undefined }).ok).toBe(false);
  expect(validateMetafieldValue("json", {}, () => 1).ok).toBe(false);
  expect(validateMetafieldValue("json", {}, new Date()).ok).toBe(false);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  expect(validateMetafieldValue("json", {}, circular).ok).toBe(false);
  let deep: unknown = "leaf";
  for (let i = 0; i < 40; i += 1) deep = [deep];
  expect(validateMetafieldValue("json", {}, deep).ok).toBe(false);
  expect(validateMetafieldValue("json", {}, "x".repeat(MAX_METAFIELD_JSON_BYTES)).ok).toBe(false);
  expect(validateMetafieldValue("json", {}, "x".repeat(MAX_METAFIELD_JSON_BYTES - 2)).ok).toBe(true);
});

test("list types validate array shape, item bounds and per-item rules", () => {
  expect(validateMetafieldValue("list.single_line_text", { maxItems: 2, maxLength: 3 }, ["a", "bc"]).ok).toBe(true);
  expect(validateMetafieldValue("list.single_line_text", { maxItems: 2 }, "a").ok).toBe(false);
  expect(validateMetafieldValue("list.single_line_text", { maxLength: 3 }, ["ok", "long"]).ok).toBe(false);
  expect(validateMetafieldValue("list.single_line_text", { choices: ["a", "b"] }, ["a", "c"]).ok).toBe(false);
  expect(validateMetafieldValue("list.integer", { min: 1, max: 10 }, [1, 10]).ok).toBe(true);
  expect(validateMetafieldValue("list.integer", { min: 1, max: 10 }, [1, 11]).ok).toBe(false);
  expect(validateMetafieldValue("list.integer", { maxItems: 2 }, [1, 2, 3]).ok).toBe(false);
  expect(validateMetafieldValue("list.integer", {}, [1, 1.5]).ok).toBe(false);
  expect(validateMetafieldValue("list.integer", {}, [1, "2"]).ok).toBe(false);
  expect(validateMetafieldValue("list.decimal", { maxItems: 1 }, [0.5]).ok).toBe(true);
  expect(validateMetafieldValue("list.decimal", { maxItems: 1 }, [0.5, 1.5]).ok).toBe(false);
  expect(validateMetafieldValue("list.decimal", {}, [Number.NaN]).ok).toBe(false);
  expect(validateMetafieldValue("list.decimal", { minItems: 1 }, []).ok).toBe(false);
});

test("caps serialized value size for text, url and list types", () => {
  expect(
    validateMetafieldValue("single_line_text", {}, "x".repeat(17000)).ok
  ).toBe(false);
  expect(
    validateMetafieldValue("url", {}, `https://example.com/${"a".repeat(17000)}`)
      .ok
  ).toBe(false);
  expect(
    validateMetafieldValue("list.single_line_text", {}, [
      "x".repeat(9000),
      "y".repeat(9000),
    ]).ok
  ).toBe(false);
  expect(
    validateMetafieldValue(
      "multi_line_text",
      {},
      "x".repeat(MAX_METAFIELD_VALUE_BYTES - 100)
    ).ok
  ).toBe(true);
});

test("returns normalized value in ok result and rejects unknown types", () => {
  const normalized = validateMetafieldValue("single_line_text", {}, "  hello  ");
  expect(normalized).toEqual({ ok: true, value: "hello" });
  const dateTime = validateMetafieldValue("date_time", {}, "2026-12-15T12:00:00+02:00");
  expect(dateTime).toEqual({ ok: true, value: "2026-12-15T10:00:00.000Z" });
  const list = validateMetafieldValue("list.single_line_text", {}, [" a ", " b "]);
  expect(list).toEqual({ ok: true, value: ["a", "b"] });
  expect(validateMetafieldValue("unknown" as never, {}, "x").ok).toBe(false);
  expect(normalizeMetafieldValue("integer", "5")).toBe("5");
});
