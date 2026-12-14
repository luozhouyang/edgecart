import { describe, expect, test } from "vitest";
import type { PromotionRuleDTO } from "@edgecart/contract";
import {
  diffPromotionRules,
  type EditableRule,
} from "@/routes/admin/promotions/-rule-editor";

const existing: PromotionRuleDTO[] = [
  {
    id: "promrule_1",
    promotionId: "promo_1",
    attribute: "sku",
    operator: "eq",
    values: ["A"],
    metadata: {},
  },
  {
    id: "promrule_2",
    promotionId: "promo_1",
    attribute: "tag",
    operator: "in",
    values: ["sale"],
    metadata: {},
  },
];

function editable(overrides: Partial<EditableRule> = {}): EditableRule {
  return {
    id: "promrule_1",
    attribute: "sku",
    operator: "eq",
    values: ["A"],
    ...overrides,
  };
}

const secondRule = editable({
  id: "promrule_2",
  attribute: "tag",
  operator: "in",
  values: ["sale"],
});

describe("diffPromotionRules", () => {
  test("leaves unchanged rules untouched", () => {
    const diff = diffPromotionRules(existing, [editable(), secondRule]);
    expect(diff.toCreate).toEqual([]);
    expect(diff.toDelete).toEqual([]);
  });

  test("creates a replacement and deletes the old id when the key changes", () => {
    const next = editable({ values: ["B"] });
    const diff = diffPromotionRules(existing, [next, secondRule]);
    expect(diff.toCreate).toEqual([next]);
    expect(diff.toDelete).toEqual(["promrule_1"]);
  });

  test("persists a metadata-only edit as a create and delete", () => {
    const next = editable({ metadata: { source: "manual" } });
    const diff = diffPromotionRules(existing, [next, secondRule]);
    expect(diff.toCreate).toEqual([next]);
    expect(diff.toDelete).toEqual(["promrule_1"]);
  });

  test("treats metadata with reordered keys as unchanged", () => {
    const withMetadata = existing.map((rule) =>
      rule.id === "promrule_1"
        ? { ...rule, metadata: { source: "manual", campaign: "winter" } }
        : rule
    );
    const next = editable({
      metadata: { campaign: "winter", source: "manual" },
    });
    const diff = diffPromotionRules(withMetadata, [next, secondRule]);
    expect(diff.toCreate).toEqual([]);
    expect(diff.toDelete).toEqual([]);
  });

  test("deletes removed rules", () => {
    const diff = diffPromotionRules(existing, [editable()]);
    expect(diff.toCreate).toEqual([]);
    expect(diff.toDelete).toEqual(["promrule_2"]);
  });

  test("creates rules that do not exist yet", () => {
    const added: EditableRule = {
      attribute: "product.handle",
      operator: "eq",
      values: ["new"],
    };
    const diff = diffPromotionRules([existing[0]!], [editable(), added]);
    expect(diff.toCreate).toEqual([added]);
    expect(diff.toDelete).toEqual([]);
  });
});
