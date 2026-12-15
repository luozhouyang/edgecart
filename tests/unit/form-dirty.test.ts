import { describe, expect, test } from "vitest";
import {
  isFormDirty,
  valuesEqual,
} from "../../apps/edgecart/src/lib/admin/form-dirty.ts";

describe("admin form dirty helpers", () => {
  test("treats structurally equal values as clean regardless of key order", () => {
    expect(
      isFormDirty(
        { name: "Ada", rules: { match: "all", conditions: [{ field: "x" }] } },
        { rules: { conditions: [{ field: "x" }], match: "all" }, name: "Ada" }
      )
    ).toBe(false);
  });

  test("detects changed, added and removed fields", () => {
    const initial = {
      name: "Ada",
      description: "",
      conditions: ["a", "b"],
    };
    expect(isFormDirty(initial, { ...initial, name: "Grace" })).toBe(true);
    expect(isFormDirty(initial, { ...initial, description: "new" })).toBe(
      true
    );
    expect(isFormDirty(initial, { ...initial, conditions: ["b", "a"] })).toBe(
      true
    );
    expect(
      isFormDirty(initial, { name: "Ada", conditions: ["a", "b"] })
    ).toBe(true);
    expect(
      valuesEqual(initial, { name: "Ada", conditions: ["a", "b"] })
    ).toBe(false);
  });

  test("handles primitives, nullish values and nested arrays", () => {
    expect(valuesEqual(null, null)).toBe(true);
    expect(valuesEqual(null, undefined)).toBe(false);
    expect(valuesEqual(0, false)).toBe(false);
    expect(valuesEqual([1, { a: null }], [1, { a: null }])).toBe(true);
    expect(valuesEqual([1, { a: null }], [1, { a: null, b: 1 }])).toBe(false);
  });
});
