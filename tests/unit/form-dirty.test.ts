import { describe, expect, test } from "vitest";
import {
  isFormDirty,
  shouldBlockNavigation,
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

  test("does not prompt or block navigation for clean forms", async () => {
    let prompts = 0;
    const confirm = () => {
      prompts += 1;
      return false;
    };
    expect(
      await shouldBlockNavigation({ dirty: false, message: "Leave?", confirm })
    ).toBe(false);
    expect(prompts).toBe(0);
  });

  test("blocks navigation only when the leave confirmation is cancelled", async () => {
    const prompts: string[] = [];
    expect(
      await shouldBlockNavigation({
        dirty: true,
        message: "Discard unsaved changes?",
        confirm: (message) => {
          prompts.push(message);
          return false;
        },
      })
    ).toBe(true);
    expect(
      await shouldBlockNavigation({
        dirty: true,
        message: "Discard unsaved changes?",
        confirm: async () => true,
      })
    ).toBe(false);
    expect(prompts).toEqual(["Discard unsaved changes?"]);
  });
});
