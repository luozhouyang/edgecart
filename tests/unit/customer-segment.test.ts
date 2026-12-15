import { Param, StringChunk } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  CUSTOMER_SEGMENT_RULE_FIELDS,
  CUSTOMER_SEGMENT_RULE_MATCHES,
  CUSTOMER_SEGMENT_RULE_OPERATORS,
} from "../../packages/contract/src/index.ts";
import { CommerceError } from "../../packages/commerce-core/src/index.ts";
import {
  SEGMENT_RULE_FIELDS,
  SEGMENT_RULE_MAX_CONDITIONS,
  SEGMENT_RULE_MAX_IN_VALUES,
  SEGMENT_RULE_OPERATORS,
  compileSegmentRules,
  listCustomerSegmentMembersForStore,
  validateSegmentRules,
} from "../../packages/commerce-sales/src/index.ts";

const EMAIL_CONDITION = {
  field: "customer.email",
  operator: "eq",
  value: "buyer@example.com",
};

function ruleGroup(conditions: unknown[], match: "all" | "any" = "all") {
  return { match, conditions };
}

function nestedGroups(wrappers: number) {
  let group: unknown = ruleGroup([EMAIL_CONDITION]);
  for (let index = 0; index < wrappers; index += 1) {
    group = ruleGroup([group]);
  }
  return group;
}

function expectInvalidData(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(CommerceError);
    expect((error as CommerceError).type).toBe("invalid_data");
    return;
  }
  throw new Error("expected an invalid_data error");
}

function inspectSql(value: unknown): { raw: string; params: unknown[] } {
  const raw: string[] = [];
  const params: unknown[] = [];

  const walk = (node: unknown): void => {
    if (node instanceof StringChunk) {
      raw.push(...node.value);
      return;
    }
    if (node instanceof Param) {
      params.push(node.value);
      return;
    }
    // Drizzle binds raw primitive chunks (for example values compared to a
    // SQL expression without a column encoder) as parameters when building
    // the final query, without wrapping them in a Param object.
    if (
      typeof node === "string" ||
      typeof node === "number" ||
      typeof node === "boolean"
    ) {
      params.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) {
        walk(entry);
      }
      return;
    }
    if (node && typeof node === "object" && "queryChunks" in node) {
      walk((node as { queryChunks: unknown[] }).queryChunks);
    }
  };

  walk(value);
  return { raw: raw.join(""), params };
}

describe("segment rule validation", () => {
  test("contract segment enums match compiler runtime lists", () => {
    expect([...CUSTOMER_SEGMENT_RULE_FIELDS]).toEqual([...SEGMENT_RULE_FIELDS]);
    expect([...CUSTOMER_SEGMENT_RULE_OPERATORS]).toEqual([
      ...SEGMENT_RULE_OPERATORS,
    ]);
    expect([...CUSTOMER_SEGMENT_RULE_MATCHES]).toEqual(["all", "any"]);
    for (const match of CUSTOMER_SEGMENT_RULE_MATCHES) {
      expect(() =>
        validateSegmentRules(ruleGroup([EMAIL_CONDITION], match))
      ).not.toThrow();
    }
    expectInvalidData(() =>
      validateSegmentRules({ match: "none", conditions: [EMAIL_CONDITION] })
    );
  });

  test("accepts every whitelisted field with a supported operator", () => {
    const cases: Array<{ field: string; operator: string; value?: unknown }> = [
      { field: "customer.email", operator: "ends_with", value: "@example.com" },
      { field: "customer.email_domain", operator: "starts_with", value: "example" },
      { field: "customer.first_name", operator: "eq", value: "Buyer" },
      { field: "customer.last_name", operator: "contains", value: "name" },
      { field: "customer.country", operator: "in", value: ["US", "CA"] },
      { field: "customer.created_at", operator: "before", value: "2026-01-01T00:00:00Z" },
      { field: "customer.orders_count", operator: "gte", value: 2 },
      { field: "customer.total_spent", operator: "gt", value: 1000 },
      { field: "customer.first_order_at", operator: "exists" },
      { field: "customer.last_order_at", operator: "after", value: Date.now() - 86_400_000 },
      { field: "customer.group_ids", operator: "nin", value: ["cusgrp_1", "cusgrp_2"] },
      { field: "customer.metafield.profile.tier", operator: "eq", value: "vip" },
      { field: "customer.metafield.profile.points", operator: "gte", value: 50 },
      { field: "customer.metafield.profile.newsletter", operator: "eq", value: true },
      { field: "customer.metafield.profile.tags", operator: "in", value: ["a", "b"] },
      { field: "customer.metafield.profile.anniversary", operator: "before", value: "2026-02-01" },
      { field: "customer.metafield.profile.tier", operator: "exists" },
    ];

    for (const entry of cases) {
      expect(() => validateSegmentRules(ruleGroup([entry]))).not.toThrow();
    }
    expect(SEGMENT_RULE_FIELDS).toHaveLength(11);
    expect(() =>
      validateSegmentRules(ruleGroup([{ field: "customer.email", operator: "exists" }]))
    ).not.toThrow();
  });

  test("rejects unknown fields and injection attempts", () => {
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          {
            field: "customer.email; drop table customer",
            operator: "eq",
            value: "x",
          },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(ruleGroup([{ field: "toString", operator: "eq", value: "x" }]))
    );
    expectInvalidData(() =>
      validateSegmentRules(ruleGroup([{ field: "customer.email", operator: "eq; drop table customer", value: "x" }]))
    );
    expectInvalidData(() =>
      validateSegmentRules(ruleGroup([{ field: "customer.email", operator: "sql", value: "x" }]))
    );
    for (const field of [
      "customer.metafield.profile",
      "customer.metafield.profile.tier.extra",
      "customer.metafield.profile.tier;drop",
      "customer.metafield..tier",
      "customer.metafield.profile.tier'",
      "customer.metafield.profile.tier\"; drop table metafield",
    ]) {
      expectInvalidData(() =>
        validateSegmentRules(ruleGroup([{ field, operator: "eq", value: "x" }]))
      );
    }

    expect(() => validateSegmentRules(ruleGroup([EMAIL_CONDITION]))).not.toThrow();
  });

  test("rejects groups nested deeper than five", () => {
    expect(() => validateSegmentRules(nestedGroups(5))).not.toThrow();
    expectInvalidData(() => validateSegmentRules(nestedGroups(6)));
  });

  test("rejects empty rule groups and malformed groups", () => {
    expectInvalidData(() => validateSegmentRules(ruleGroup([])));
    expectInvalidData(() =>
      validateSegmentRules(ruleGroup([ruleGroup([], "any")]))
    );
    expectInvalidData(() =>
      validateSegmentRules({ match: "none", conditions: [EMAIL_CONDITION] })
    );
    expectInvalidData(() =>
      validateSegmentRules({ match: "all", conditions: EMAIL_CONDITION })
    );
    expectInvalidData(() => validateSegmentRules({ conditions: [EMAIL_CONDITION] }));
    expectInvalidData(() => validateSegmentRules([EMAIL_CONDITION]));
    expectInvalidData(() => validateSegmentRules("customer.email eq x"));
  });

  test("rejects lists longer than the bound-parameter limit", () => {
    const values = Array.from(
      { length: SEGMENT_RULE_MAX_IN_VALUES },
      (_, index) => `buyer${index}@example.com`
    );
    expect(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.email", operator: "in", value: values }])
      )
    ).not.toThrow();
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          {
            field: "customer.email",
            operator: "in",
            value: [...values, "one-too-many@example.com"],
          },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.email", operator: "nin", value: [] }])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.email", operator: "in", value: "x" }])
      )
    );
  });

  test("caps the total condition count below D1's parameter limit", () => {
    const conditions = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        field: "customer.email",
        operator: "eq",
        value: `buyer${index}@example.com`,
      }));
    expect(() =>
      validateSegmentRules(ruleGroup(conditions(SEGMENT_RULE_MAX_CONDITIONS)))
    ).not.toThrow();
    expectInvalidData(() =>
      validateSegmentRules(ruleGroup(conditions(SEGMENT_RULE_MAX_CONDITIONS + 1)))
    );

    // Metafield conditions consume more of the bound-parameter budget.
    const metafieldConditions = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        field: `customer.metafield.profile.attr${index}`,
        operator: "eq",
        value: "x",
      }));
    expect(() =>
      validateSegmentRules(ruleGroup(metafieldConditions(8)))
    ).not.toThrow();
    expectInvalidData(() =>
      validateSegmentRules(ruleGroup(metafieldConditions(9)))
    );

    const metafieldExistsConditions = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        field: `customer.metafield.profile.attr${index}`,
        operator: "exists",
      }));
    expect(() =>
      validateSegmentRules(ruleGroup(metafieldExistsConditions(22)))
    ).not.toThrow();
    expectInvalidData(() =>
      validateSegmentRules(ruleGroup(metafieldExistsConditions(23)))
    );

    const compiled = compileSegmentRules(
      "str_test",
      ruleGroup(metafieldExistsConditions(22)) as never
    );
    const inspected = inspectSql(compiled);
    // 4 params per exists condition plus the store scope parameter.
    expect(inspected.params).toHaveLength(22 * 4 + 1);
    expect(inspected.params.length).toBeLessThanOrEqual(100 - 2);
  });

  test("rejects unsupported operator and value combinations", () => {
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          { field: "customer.orders_count", operator: "contains", value: 2 },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.email", operator: "gt", value: "a" }])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.country", operator: "eq", value: "USA" }])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          { field: "customer.orders_count", operator: "gte", value: "2" },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          {
            field: "customer.created_at",
            operator: "gte",
            value: "not-a-date",
          },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          {
            field: "customer.last_order_at",
            operator: "within_last_days",
            value: -1,
          },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          {
            field: "customer.last_order_at",
            operator: "within_last_days",
            value: 1.5,
          },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.email", operator: "eq", value: null }])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          { field: "customer.email", operator: "eq", value: { $ne: "x" } },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.group_ids", operator: "eq", value: "" }])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.country", operator: "exists" }])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([{ field: "customer.orders_count", operator: "ends_with", value: "2" }])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          { field: "customer.metafield.profile.tier", operator: "contains", value: 5 },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          { field: "customer.metafield.profile.tier", operator: "eq", value: null },
        ])
      )
    );
    expectInvalidData(() =>
      validateSegmentRules(
        ruleGroup([
          { field: "customer.metafield.profile.tier", operator: "within_last_days", value: -1 },
        ])
      )
    );

    const maxText = "a".repeat(320);
    expect(() =>
      validateSegmentRules(
        ruleGroup([
          { field: "customer.metafield.profile.tier", operator: "contains", value: maxText },
        ])
      )
    ).not.toThrow();
    for (const operator of ["contains", "starts_with", "ends_with"]) {
      expectInvalidData(() =>
        validateSegmentRules(
          ruleGroup([
            {
              field: "customer.metafield.profile.tier",
              operator,
              value: `${maxText}a`,
            },
          ])
        )
      );
    }
  });

  test("compiles values as bound parameters instead of raw SQL", () => {
    const payload = "x' or 1=1 --";
    const condition = compileSegmentRules("str_test", {
      match: "all",
      conditions: [
        { field: "customer.email", operator: "eq", value: payload },
        { field: "customer.orders_count", operator: "gte", value: 2 },
      ],
    });
    const inspected = inspectSql(condition);

    expect(inspected.raw.toLowerCase()).not.toContain("or 1=1");
    expect(inspected.raw.toLowerCase()).not.toContain("drop table");
    expect(inspected.params).toContain(payload);
    expect(inspected.params).toContain("str_test");
    expect(inspected.params).toContain(2);
  });

  test("binds in and nin lists as one JSON parameter", () => {
    const values = Array.from(
      { length: SEGMENT_RULE_MAX_IN_VALUES },
      (_, index) => `buyer${index}@example.com`
    );
    const condition = compileSegmentRules("str_test", {
      match: "all",
      conditions: [
        { field: "customer.email", operator: "in", value: values },
        {
          field: "customer.orders_count",
          operator: "nin",
          value: [1, 2, 3],
        },
      ],
    });
    const inspected = inspectSql(condition);

    expect(inspected.raw).toContain("json_each");
    expect(inspected.params).toContain(JSON.stringify(values));
    expect(inspected.params).toContain(JSON.stringify([1, 2, 3]));
    // storeId + one JSON parameter per list, not 100+ bound values.
    expect(inspected.params).toHaveLength(3);
  });
});

describe("segment member list limits", () => {
  test("rejects out-of-range limits and offsets before querying", async () => {
    for (const limit of [0, -1, 1.5, 101]) {
      await expect(
        listCustomerSegmentMembersForStore(null as never, "str_test", "cusseg_1", {
          limit,
        })
      ).rejects.toMatchObject({ type: "invalid_data" });
    }
    await expect(
      listCustomerSegmentMembersForStore(null as never, "str_test", "cusseg_1", {
        offset: -1,
      })
    ).rejects.toMatchObject({ type: "invalid_data" });
    await expect(
      listCustomerSegmentMembersForStore(null as never, "str_test", "cusseg_1", {
        offset: 1.5,
      })
    ).rejects.toMatchObject({ type: "invalid_data" });
  });
});
