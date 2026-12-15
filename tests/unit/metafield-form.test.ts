import { describe, expect, test } from "vitest";
import type {
  MetafieldDefinitionDTO,
  MetafieldDTO,
  MetafieldOwnerType,
  MetafieldType,
  MetafieldValidations,
  MetafieldValue,
} from "@edgecart/contract";
import {
  applyMetafieldValueRemoval,
  buildMetafieldDeletePlan,
  buildMetafieldFormState,
  buildMetafieldUpsertPlan,
  formatMetafieldValueForForm,
  hasMetafieldChanges,
  indexMetafieldValuesByDefinition,
  isoToDateTimeLocal,
  parseMetafieldFormValue,
  removeMetafieldValue,
  toTimezoneQualifiedIso,
} from "../../apps/edgecart/src/lib/admin/metafield-form.ts";

function makeDefinition(
  type: MetafieldType,
  validations: MetafieldValidations | null = null,
  overrides: Partial<MetafieldDefinitionDTO> = {}
): MetafieldDefinitionDTO {
  return {
    id: "def_" + type.replace(/[^a-z0-9]/gi, "_"),
    ownerType: "product",
    namespace: "specs",
    key: "value",
    name: "Value",
    description: null,
    type,
    validations,
    storefrontVisibility: "none",
    valueCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeValue(
  definitionId: string,
  type: MetafieldType,
  value: MetafieldValue,
  ownerType: MetafieldOwnerType = "product"
): MetafieldDTO {
  return {
    id: "mf_" + definitionId,
    definitionId,
    ownerType,
    ownerId: "owner_1",
    namespace: "specs",
    key: "value",
    name: "Value",
    description: null,
    type,
    validations: null,
    storefrontVisibility: "none",
    value,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("metafield form display", () => {
  test("fills defaults for missing values", () => {
    const booleanDefinition = makeDefinition("boolean", null, {
      id: "bool",
    });
    const textDefinition = makeDefinition("single_line_text", null, {
      id: "text",
    });
    const draft = buildMetafieldFormState(
      [booleanDefinition, textDefinition],
      []
    );
    expect(draft).toEqual({ bool: "", text: "" });
    expect(formatMetafieldValueForForm("boolean", undefined)).toBe("");
  });

  test("formats each type for its form control", () => {
    expect(formatMetafieldValueForForm("multi_line_text", "a\nb")).toBe(
      "a\nb"
    );
    expect(formatMetafieldValueForForm("integer", 42)).toBe("42");
    expect(formatMetafieldValueForForm("decimal", 3.5)).toBe("3.5");
    expect(formatMetafieldValueForForm("boolean", true)).toBe("true");
    expect(formatMetafieldValueForForm("date", "2026-02-14")).toBe(
      "2026-02-14"
    );
    expect(formatMetafieldValueForForm("url", "https://example.com")).toBe(
      "https://example.com"
    );
    expect(
      formatMetafieldValueForForm("json", { color: "red", sizes: [1, 2] })
    ).toBe('{\n  "color": "red",\n  "sizes": [\n    1,\n    2\n  ]\n}');
    expect(
      formatMetafieldValueForForm("list.single_line_text", ["a", "b"])
    ).toBe("a\nb");
    expect(formatMetafieldValueForForm("list.integer", [1, 2])).toBe("1\n2");
  });

  test("formats date_time values into datetime-local and back", () => {
    const iso = "2026-05-01T12:34:56.000Z";
    const local = formatMetafieldValueForForm("date_time", iso);
    expect(local).toBe(isoToDateTimeLocal(iso));
    expect(local).not.toMatch(/Z$/);
    const parsed = parseMetafieldFormValue(
      makeDefinition("date_time"),
      local
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(typeof parsed.value).toBe("string");
      expect(Date.parse(parsed.value as string)).toBe(Date.parse(iso));
      expect(parsed.value as string).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
      );
    }
  });

  test("uses stored values instead of defaults", () => {
    const definitions = [
      makeDefinition("single_line_text", null, { id: "text" }),
      makeDefinition("boolean", null, { id: "bool" }),
      makeDefinition("json", null, { id: "json" }),
    ];
    const draft = buildMetafieldFormState(definitions, [
      makeValue("text", "single_line_text", "cotton"),
      makeValue("bool", "boolean", true),
      makeValue("json", "json", [1, "two"]),
    ]);
    expect(draft.text).toBe("cotton");
    expect(draft.bool).toBe("true");
    expect(draft.json).toBe('[\n  1,\n  "two"\n]');
  });
});

describe("date_time conversion", () => {
  test("converts datetime-local to a timezone-qualified ISO string", () => {
    const iso = toTimezoneQualifiedIso("2026-03-04T05:06");
    expect(iso).not.toBeNull();
    expect(iso).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
    expect(Date.parse(iso!)).toBe(new Date(2026, 2, 4, 5, 6, 0, 0).getTime());
  });

  test("preserves seconds and normalizes existing offsets", () => {
    expect(toTimezoneQualifiedIso("2026-01-02T03:04:05+02:00")).toBe(
      "2026-01-02T01:04:05.000Z"
    );
    expect(toTimezoneQualifiedIso("2026-01-02T03:04:05Z")).toBe(
      "2026-01-02T03:04:05.000Z"
    );
    const withSeconds = toTimezoneQualifiedIso("2026-03-04T05:06:07");
    expect(withSeconds).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
  });

  test("rejects empty, malformed and invalid calendar values", () => {
    expect(toTimezoneQualifiedIso("")).toBeNull();
    expect(toTimezoneQualifiedIso("2026-02-30T10:00:00")).toBeNull();
    expect(toTimezoneQualifiedIso("2026-01-02 03:04:05")).toBeNull();
    expect(toTimezoneQualifiedIso("2026-01-02T25:00:00")).toBeNull();
    expect(toTimezoneQualifiedIso("2026-01-02T03:04:05+99:00")).toBeNull();
  });
});

describe("parseMetafieldFormValue", () => {
  test("parses and normalizes text like the backend", () => {
    expect(
      parseMetafieldFormValue(makeDefinition("single_line_text"), "  hello  ")
    ).toEqual({ ok: true, value: "hello" });
    expect(
      parseMetafieldFormValue(
        makeDefinition("single_line_text"),
        "a\r\nb"
      )
    ).toEqual({ ok: true, value: "a b" });
    expect(
      parseMetafieldFormValue(
        makeDefinition("multi_line_text"),
        "a\r\nb\rc"
      )
    ).toEqual({ ok: true, value: "a\nb\nc" });

    const def = makeDefinition("single_line_text", {
      minLength: 3,
      maxLength: 5,
    });
    expect(parseMetafieldFormValue(def, "  ab  ").ok).toBe(false);
    expect(parseMetafieldFormValue(def, "abcdef").ok).toBe(false);
    expect(parseMetafieldFormValue(def, "  hello  ")).toEqual({
      ok: true,
      value: "hello",
    });
    expect(parseMetafieldFormValue(def, "  abcd  ")).toEqual({
      ok: true,
      value: "abcd",
    });
  });

  test("validates choices and regex for text", () => {
    const choices = makeDefinition("single_line_text", {
      choices: ["red", "blue"],
    });
    expect(parseMetafieldFormValue(choices, "red")).toEqual({
      ok: true,
      value: "red",
    });
    expect(parseMetafieldFormValue(choices, "green").ok).toBe(false);

    const regex = makeDefinition("single_line_text", {
      regex: "^[A-Z]{2}-\\d+$",
    });
    expect(parseMetafieldFormValue(regex, "AB-12")).toEqual({
      ok: true,
      value: "AB-12",
    });
    expect(parseMetafieldFormValue(regex, "ab-12").ok).toBe(false);
  });

  test("parses numbers and respects bounds", () => {
    expect(parseMetafieldFormValue(makeDefinition("integer"), "12")).toEqual({
      ok: true,
      value: 12,
    });
    expect(parseMetafieldFormValue(makeDefinition("integer"), "1.5").ok).toBe(
      false
    );
    expect(parseMetafieldFormValue(makeDefinition("integer"), "").ok).toBe(
      false
    );
    expect(parseMetafieldFormValue(makeDefinition("decimal"), "3.5")).toEqual({
      ok: true,
      value: 3.5,
    });
    expect(parseMetafieldFormValue(makeDefinition("decimal"), "abc").ok).toBe(
      false
    );

    const ranged = makeDefinition("integer", { min: 1, max: 10 });
    expect(parseMetafieldFormValue(ranged, "0").ok).toBe(false);
    expect(parseMetafieldFormValue(ranged, "11").ok).toBe(false);
    expect(parseMetafieldFormValue(ranged, "10")).toEqual({
      ok: true,
      value: 10,
    });
  });

  test("parses boolean, date, url and json values", () => {
    expect(
      parseMetafieldFormValue(makeDefinition("boolean"), "true")
    ).toEqual({ ok: true, value: true });
    expect(
      parseMetafieldFormValue(makeDefinition("boolean"), "false")
    ).toEqual({ ok: true, value: false });
    expect(
      parseMetafieldFormValue(makeDefinition("boolean"), "").ok
    ).toBe(false);
    expect(
      parseMetafieldFormValue(makeDefinition("boolean"), "yes").ok
    ).toBe(false);

    expect(
      parseMetafieldFormValue(makeDefinition("date"), "2026-02-28")
    ).toEqual({ ok: true, value: "2026-02-28" });
    expect(
      parseMetafieldFormValue(makeDefinition("date"), "2026-02-30").ok
    ).toBe(false);

    expect(
      parseMetafieldFormValue(
        makeDefinition("url"),
        " https://example.com/a "
      )
    ).toEqual({ ok: true, value: "https://example.com/a" });
    expect(
      parseMetafieldFormValue(makeDefinition("url"), "ftp://example.com").ok
    ).toBe(false);

    expect(
      parseMetafieldFormValue(makeDefinition("json"), '{"a":1}')
    ).toEqual({ ok: true, value: { a: 1 } });
    expect(
      parseMetafieldFormValue(makeDefinition("json"), "null")
    ).toEqual({ ok: true, value: null });
    expect(parseMetafieldFormValue(makeDefinition("json"), "{").ok).toBe(
      false
    );
  });

  test("parses list variants with min/max items", () => {
    expect(
      parseMetafieldFormValue(
        makeDefinition("list.single_line_text"),
        " one \n\n two "
      )
    ).toEqual({ ok: true, value: ["one", "two"] });

    const numeric = makeDefinition("list.integer", {
      minItems: 1,
      maxItems: 2,
      min: 0,
      max: 5,
    });
    expect(parseMetafieldFormValue(numeric, "1, 2")).toEqual({
      ok: true,
      value: [1, 2],
    });
    expect(parseMetafieldFormValue(numeric, "1\n2\n3").ok).toBe(false);
    expect(parseMetafieldFormValue(numeric, "").ok).toBe(false);
    expect(parseMetafieldFormValue(numeric, "1, 9").ok).toBe(false);
    expect(parseMetafieldFormValue(numeric, "1, x").ok).toBe(false);

    expect(
      parseMetafieldFormValue(
        makeDefinition("list.decimal"),
        "1.5\n2.25"
      )
    ).toEqual({ ok: true, value: [1.5, 2.25] });
  });
});

describe("upsert planning", () => {
  test("sends only changed values and converts them", () => {
    const definitions = [
      makeDefinition("single_line_text", null, { id: "text" }),
      makeDefinition("integer", null, { id: "num" }),
      makeDefinition("boolean", null, { id: "bool" }),
      makeDefinition("list.integer", null, { id: "list" }),
    ];
    const initial = { text: "old", num: "1", bool: "false", list: "1\n2" };
    const current = { text: "old", num: "2", bool: "true", list: "3, 4" };
    const plan = buildMetafieldUpsertPlan(definitions, initial, current);
    expect(plan.errors).toEqual({});
    expect(plan.values).toEqual([
      { definitionId: "num", value: 2 },
      { definitionId: "bool", value: true },
      { definitionId: "list", value: [3, 4] },
    ]);
    expect(hasMetafieldChanges(definitions, initial, current)).toBe(true);
    expect(hasMetafieldChanges(definitions, initial, initial)).toBe(false);
  });

  test("reports validation errors per definition and excludes them", () => {
    const definitions = [
      makeDefinition("integer", { min: 0 }, { id: "num" }),
      makeDefinition("date_time", null, { id: "when" }),
    ];
    const initial = { num: "1", when: "" };
    const current = { num: "-1", when: "2026-01-02T03:04:05" };
    const plan = buildMetafieldUpsertPlan(definitions, initial, current);
    expect(Object.keys(plan.errors)).toEqual(["num"]);
    expect(plan.errors.num).toMatch(/at least 0/i);
    expect(plan.values).toHaveLength(1);
    expect(plan.values[0].definitionId).toBe("when");
    expect(plan.values[0].value).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
  });

  test("returns an empty plan when nothing changed", () => {
    const definitions = [makeDefinition("json", null, { id: "json" })];
    const initial = { json: '{"a": 1}' };
    expect(buildMetafieldUpsertPlan(definitions, initial, initial)).toEqual({
      values: [],
      errors: {},
    });
  });

  test("allows explicitly saving false for an unset boolean", () => {
    const definitions = [makeDefinition("boolean", null, { id: "flag" })];
    const initial = { flag: "" };
    const current = { flag: "false" };
    expect(buildMetafieldUpsertPlan(definitions, initial, current)).toEqual({
      values: [{ definitionId: "flag", value: false }],
      errors: {},
    });
    expect(hasMetafieldChanges(definitions, initial, current)).toBe(true);
    expect(hasMetafieldChanges(definitions, initial, initial)).toBe(false);
  });

  test("blank text sends an empty string rather than deleting the value", () => {
    const definitions = [
      makeDefinition("single_line_text", null, { id: "text" }),
    ];
    const initial = { text: "hello" };
    const current = { text: "   " };
    const plan = buildMetafieldUpsertPlan(definitions, initial, current);
    expect(plan.errors).toEqual({});
    expect(plan.values).toEqual([{ definitionId: "text", value: "" }]);
  });
});

describe("stored values and deletion", () => {
  const definitions = [
    makeDefinition("single_line_text", null, { id: "title" }),
    makeDefinition("integer", null, { id: "count" }),
  ];

  function storedValues(): MetafieldDTO[] {
    return [
      makeValue("title", "single_line_text", "old"),
      makeValue("count", "integer", 3),
    ];
  }

  test("indexes stored records by definition id", () => {
    const values = storedValues();
    const byDefinition = indexMetafieldValuesByDefinition(values);
    expect(byDefinition.get("title")).toBe(values[0]);
    expect(byDefinition.get("count")).toBe(values[1]);
    expect(byDefinition.get("missing")).toBeUndefined();
  });

  test("plans DELETE by stored value id and rejects missing values", () => {
    const values = storedValues();
    const plan = buildMetafieldDeletePlan(definitions[0], values);
    expect(plan).toEqual({
      ok: true,
      definitionId: "title",
      valueId: "mf_title",
    });
    expect(buildMetafieldDeletePlan({ id: "missing", name: "Missing" }, values))
      .toEqual({
        ok: false,
        message: 'No stored value to remove for "Missing".',
      });

    const remaining = removeMetafieldValue(values, "mf_title");
    expect(remaining.map((value) => value.id)).toEqual(["mf_count"]);
  });

  test("resets the removed definition and keeps other dirty edits", () => {
    const initial = { title: "old", count: "3" };
    const current = { title: "edited", count: "4" };
    const remaining = removeMetafieldValue(storedValues(), "mf_title");
    const next = applyMetafieldValueRemoval(
      definitions,
      current,
      remaining,
      "title"
    );
    expect(next.initialDraft).toEqual({ title: "", count: "3" });
    expect(next.draft).toEqual({ title: "", count: "4" });
    expect(next.dirty).toBe(true);

    const clean = applyMetafieldValueRemoval(
      definitions,
      initial,
      remaining,
      "title"
    );
    expect(clean.draft).toEqual({ title: "", count: "3" });
    expect(clean.dirty).toBe(false);
  });
});
