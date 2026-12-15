import { beforeEach, describe, expect, test } from "vitest";
import app from "../../apps/edgecart/src/server/app.ts";
import {
  createMetafieldDefinitionForStore,
  customer,
  deleteMetafieldDefinitionForStore,
  deleteMetafieldValueForStore,
  listMetafieldDefinitionsForStore,
  listMetafieldsForOwner,
  metafield,
  metafieldDefinition,
  order,
  parseListParams,
  product,
  store,
  updateMetafieldDefinitionForStore,
  upsertMetafieldsForOwner,
} from "../../packages/commerce/src/index.ts";
import type { CommerceDatabase } from "../../packages/commerce/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const defaultListParams = () =>
  parseListParams(
    {},
    {
      defaultLimit: 20,
      allowedOrder: ["created_at", "updated_at", "name", "namespace", "key"],
      defaultOrder: { field: "created_at", direction: "desc" },
    }
  );

let db: CommerceDatabase;
let storeId = "";
let productId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  productId = seeded.productId;
});

function createDefinition(
  overrides: Partial<Parameters<typeof createMetafieldDefinitionForStore>[2]> = {}
) {
  return createMetafieldDefinitionForStore(db, storeId, {
    ownerType: "product",
    namespace: "specs",
    key: "material",
    name: "Material",
    type: "single_line_text",
    storefrontVisibility: "public",
    ...overrides,
  });
}

async function seedSecondStore(): Promise<{ store2Id: string; product2Id: string }> {
  const store2Id = "str_other";
  const product2Id = "prod_other";
  await db.insert(store).values({
    id: store2Id,
    name: "Other store",
    handle: "other-store",
  } as never);
  await db.insert(product).values({
    id: product2Id,
    storeId: store2Id,
    title: "Other product",
    handle: "other-product",
    status: "published",
  } as never);
  return { store2Id, product2Id };
}

test("defines a public product metafield and stores a value", async () => {
  const definition = await createDefinition();
  expect(definition.id).toMatch(/^mfdef_/);
  expect(definition.storefrontVisibility).toBe("public");
  expect(definition.validations).toBeNull();
  expect(definition.valueCount).toBe(0);

  const values = await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definition.id, value: "  cotton  " }],
  });
  expect(values).toHaveLength(1);
  expect(values[0]).toMatchObject({
    definitionId: definition.id,
    ownerType: "product",
    ownerId: productId,
    namespace: "specs",
    key: "material",
    name: "Material",
    type: "single_line_text",
    storefrontVisibility: "public",
    value: "cotton",
  });

  const listed = await listMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
  });
  expect(listed).toHaveLength(1);
  expect(listed[0]?.value).toBe("cotton");

  const definitions = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    defaultListParams()
  );
  expect(definitions.count).toBe(1);
  expect(definitions.metafieldDefinitions[0]?.valueCount).toBe(1);
});

test("rejects a value that fails validation and a cross-store owner", async () => {
  const definition = await createDefinition({
    key: "year",
    name: "Year",
    type: "integer",
    storefrontVisibility: "none",
  });
  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [{ definitionId: definition.id, value: "abc" }],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [
        {
          definitionId: definition.id,
          value: Number.MAX_SAFE_INTEGER + 1,
        },
      ],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const { product2Id } = await seedSecondStore();
  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: product2Id,
      values: [{ definitionId: definition.id, value: 2026 }],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: "prod_missing",
      values: [{ definitionId: definition.id, value: 2026 }],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
});

test("rejects invalid definition types, validations and duplicate namespace/key", async () => {
  await expect(
    createDefinition({ type: "unknown" as never })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({
      key: "code",
      type: "single_line_text",
      validations: { regex: "(" },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({
      key: "count",
      type: "integer",
      validations: { min: 10, max: 1 },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({
      key: "tags",
      type: "integer",
      validations: { maxItems: 2 },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({
      key: "nullable_rule",
      validations: { maxLength: null } as never,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({
      key: "long_regex",
      validations: { regex: "a".repeat(300) },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({
      key: "complex_regex",
      validations: { regex: "(a+)+$" },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await createDefinition();
  await expect(createDefinition()).rejects.toMatchObject({
    type: "conflict",
    status: 409,
  });
  // Namespace/key uniqueness is scoped to the owner type.
  const variantDefinition = await createDefinition({
    ownerType: "product_variant",
  });
  expect(variantDefinition.ownerType).toBe("product_variant");

  const { store2Id } = await seedSecondStore();
  const otherStoreDefinition = await createMetafieldDefinitionForStore(
    db,
    store2Id,
    {
      ownerType: "product",
      namespace: "specs",
      key: "material",
      name: "Material",
      type: "single_line_text",
    }
  );
  expect(otherStoreDefinition.storefrontVisibility).toBe("none");
});

test("enforces identifier format, lengths and collision safety", async () => {
  for (const overrides of [
    { namespace: "Specs" },
    { namespace: "spec.key" },
    { namespace: "spec key" },
    { namespace: " specs" },
    { namespace: "a".repeat(33) },
    { key: "Material" },
    { key: "spec.key" },
    { key: "spec key" },
    { key: "a".repeat(33) },
  ]) {
    await expect(createDefinition(overrides)).rejects.toMatchObject({
      type: "invalid_data",
    });
  }
  await expect(
    createDefinition({ name: "x".repeat(101) })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({ description: "x".repeat(501) })
  ).rejects.toMatchObject({ type: "invalid_data" });

  // Dotted namespace/key pairs that would collide as namespace.key are rejected.
  await expect(
    createDefinition({ namespace: "a.b", key: "c" })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({ namespace: "a", key: "b.c" })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const first = await createDefinition({
    namespace: "a_b",
    key: "c",
    name: "AB C",
  });
  const second = await createDefinition({
    namespace: "a",
    key: "b_c",
    name: "A BC",
  });
  expect(first.id).not.toBe(second.id);
  const listed = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    defaultListParams()
  );
  expect(listed.count).toBe(2);
});

test("forces storefront visibility none for customer, order and store metafields", async () => {
  await db.insert(customer).values({
    id: "cus_mf",
    storeId,
    email: "mf-owner@example.com",
  } as never);
  await db.insert(order).values({
    id: "ord_mf",
    storeId,
    cartId: "cart_mf",
    displayId: 1,
    currencyCode: "usd",
    email: "mf-owner@example.com",
  } as never);

  for (const ownerType of ["customer", "order", "store"] as const) {
    const definition = await createDefinition({
      ownerType,
      namespace: "internal",
      key: "note",
      name: "Note",
      storefrontVisibility: "public",
    });
    expect(definition.storefrontVisibility).toBe("none");

    const updated = await updateMetafieldDefinitionForStore(
      db,
      storeId,
      definition.id,
      { storefrontVisibility: "public" }
    );
    expect(updated.storefrontVisibility).toBe("none");
  }

  const productDefinition = await createDefinition({
    key: "public_note",
    storefrontVisibility: "public",
  });
  expect(productDefinition.storefrontVisibility).toBe("public");
});

test("updates and deletes definitions with store scoping", async () => {
  const definition = await createDefinition();
  const updated = await updateMetafieldDefinitionForStore(
    db,
    storeId,
    definition.id,
    {
      name: "Fabric",
      description: "Primary fabric",
      validations: { maxLength: 40, choices: ["cotton", "wool"] },
      storefrontVisibility: "none",
    }
  );
  expect(updated).toMatchObject({
    name: "Fabric",
    description: "Primary fabric",
    validations: { maxLength: 40, choices: ["cotton", "wool"] },
    storefrontVisibility: "none",
  });

  await expect(
    updateMetafieldDefinitionForStore(db, storeId, definition.id, {
      validations: { minLength: 10, maxLength: 2 },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const other = await createDefinition({ key: "color", name: "Color" });
  await expect(
    updateMetafieldDefinitionForStore(db, storeId, other.id, {
      namespace: "specs",
      key: "material",
    })
  ).rejects.toMatchObject({ type: "conflict" });

  const { store2Id } = await seedSecondStore();
  await expect(
    updateMetafieldDefinitionForStore(db, store2Id, definition.id, {
      name: "Hacked",
    })
  ).rejects.toMatchObject({ type: "not_found" });
  await expect(
    deleteMetafieldDefinitionForStore(db, store2Id, definition.id)
  ).rejects.toMatchObject({ type: "not_found" });

  const deletedId = await deleteMetafieldDefinitionForStore(
    db,
    storeId,
    other.id
  );
  expect(deletedId).toBe(other.id);
  const afterDelete = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    defaultListParams()
  );
  expect(afterDelete.metafieldDefinitions.map((row) => row.id)).toEqual([
    definition.id,
  ]);
  await expect(
    deleteMetafieldDefinitionForStore(db, storeId, other.id)
  ).rejects.toMatchObject({ type: "not_found" });

  // Soft delete releases the unique name.
  const recreated = await createDefinition({ key: "color", name: "Color" });
  expect(recreated.id).not.toBe(other.id);
});

test("revalidates existing values on definition updates and leaves state unchanged on conflict", async () => {
  const definition = await createDefinition({
    key: "weight",
    name: "Weight",
    type: "integer",
    storefrontVisibility: "none",
  });
  await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definition.id, value: 5 }],
  });

  await expect(
    updateMetafieldDefinitionForStore(db, storeId, definition.id, {
      type: "single_line_text",
    })
  ).rejects.toMatchObject({ type: "conflict" });
  await expect(
    updateMetafieldDefinitionForStore(db, storeId, definition.id, {
      validations: { min: 6, max: 10 },
    })
  ).rejects.toMatchObject({ type: "conflict" });

  const afterFailed = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    defaultListParams()
  );
  expect(afterFailed.metafieldDefinitions[0]).toMatchObject({
    id: definition.id,
    type: "integer",
    validations: null,
    storefrontVisibility: "none",
    valueCount: 1,
  });
  const valuesAfterFailed = await listMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
  });
  expect(valuesAfterFailed).toHaveLength(1);
  expect(valuesAfterFailed[0]).toMatchObject({ type: "integer", value: 5 });

  const updated = await updateMetafieldDefinitionForStore(
    db,
    storeId,
    definition.id,
    {
      validations: { min: 0, max: 6 },
      storefrontVisibility: "public",
    }
  );
  expect(updated).toMatchObject({
    validations: { min: 0, max: 6 },
    storefrontVisibility: "public",
    valueCount: 1,
  });

  const retyped = await updateMetafieldDefinitionForStore(
    db,
    storeId,
    definition.id,
    { type: "decimal" }
  );
  expect(retyped).toMatchObject({
    type: "decimal",
    validations: { min: 0, max: 6 },
    valueCount: 1,
  });
  const finalValues = await listMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
  });
  expect(finalValues[0]).toMatchObject({ type: "decimal", value: 5 });
});

test("normalizes existing values atomically when definition type or rules change", async () => {
  const definition = await createDefinition({
    key: "message",
    name: "Message",
    type: "multi_line_text",
    storefrontVisibility: "none",
  });
  await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definition.id, value: "  cotton\n " }],
  });

  await expect(
    updateMetafieldDefinitionForStore(db, storeId, definition.id, {
      type: "single_line_text",
      validations: { choices: ["wool"] },
    })
  ).rejects.toMatchObject({ type: "conflict" });
  const unchanged = await listMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
  });
  expect(unchanged[0]).toMatchObject({
    type: "multi_line_text",
    value: "  cotton\n ",
  });

  await createDefinition({
    key: "fabric",
    name: "Fabric",
    storefrontVisibility: "none",
  });
  await expect(
    updateMetafieldDefinitionForStore(db, storeId, definition.id, {
      key: "fabric",
      type: "single_line_text",
      validations: { maxLength: 6, choices: ["cotton"] },
    })
  ).rejects.toMatchObject({ type: "conflict" });
  const afterCollision = await listMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
  });
  expect(afterCollision[0]).toMatchObject({
    type: "multi_line_text",
    value: "  cotton\n ",
  });

  const updated = await updateMetafieldDefinitionForStore(
    db,
    storeId,
    definition.id,
    {
      type: "single_line_text",
      validations: { maxLength: 6, choices: ["cotton"] },
    }
  );
  expect(updated).toMatchObject({
    type: "single_line_text",
    validations: { maxLength: 6, choices: ["cotton"] },
    valueCount: 1,
  });
  const normalized = await listMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
  });
  expect(normalized[0]).toMatchObject({
    type: "single_line_text",
    value: "cotton",
  });
  const rawRows = await db.select().from(metafield);
  expect(rawRows[0]?.value).toBe("cotton");
});

test("enforces per-value, validation config and per-owner size limits", async () => {
  const textDefinition = await createDefinition({
    key: "big_text",
    name: "Big text",
    storefrontVisibility: "none",
  });
  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [{ definitionId: textDefinition.id, value: "x".repeat(17000) }],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const urlDefinition = await createDefinition({
    key: "big_url",
    name: "Big URL",
    type: "url",
    storefrontVisibility: "none",
  });
  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [
        {
          definitionId: urlDefinition.id,
          value: `https://example.com/${"a".repeat(17000)}`,
        },
      ],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const listDefinition = await createDefinition({
    key: "big_list",
    name: "Big list",
    type: "list.single_line_text",
    storefrontVisibility: "none",
  });
  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [
        {
          definitionId: listDefinition.id,
          value: ["x".repeat(9000), "y".repeat(9000)],
        },
      ],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await expect(
    createDefinition({
      key: "too_many_choices",
      validations: {
        choices: Array.from({ length: 101 }, (_, index) => `choice_${index}`),
      },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createDefinition({
      key: "long_choice",
      validations: { choices: ["x".repeat(101)] },
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const definitions: Array<Awaited<ReturnType<typeof createDefinition>>> = [];
  for (let index = 0; index < 5; index += 1) {
    definitions.push(
      await createDefinition({
        key: `part_${index}`,
        name: `Part ${index}`,
        storefrontVisibility: "none",
      })
    );
  }
  const largeValue = "x".repeat(14000);
  const firstFour = await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: definitions.slice(0, 4).map((definition) => ({
      definitionId: definition.id,
      value: largeValue,
    })),
  });
  expect(firstFour).toHaveLength(4);

  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [{ definitionId: definitions[4]!.id, value: largeValue }],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  expect(
    await listMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
    })
  ).toHaveLength(4);

  const replaced = await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definitions[0]!.id, value: "small" }],
  });
  expect(replaced).toHaveLength(4);
  expect(
    replaced.find((value) => value.definitionId === definitions[0]!.id)?.value
  ).toBe("small");
});

test("deleting a definition with values requires force and soft-deletes both", async () => {
  const definition = await createDefinition();
  const values = await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definition.id, value: "cotton" }],
  });
  const valueId = values[0]!.id;

  await expect(
    deleteMetafieldDefinitionForStore(db, storeId, definition.id)
  ).rejects.toMatchObject({ type: "conflict", status: 409 });

  expect(
    await listMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
    })
  ).toHaveLength(1);
  const rawDefinitionBeforeForce = await db.select().from(metafieldDefinition);
  const rawValueBeforeForce = await db.select().from(metafield);
  expect(rawDefinitionBeforeForce[0]?.deletedAt).toBeNull();
  expect(rawValueBeforeForce.find((row) => row.id === valueId)?.deletedAt).toBeNull();

  await deleteMetafieldDefinitionForStore(db, storeId, definition.id, true);
  const definitionRows = await db.select().from(metafieldDefinition);
  const valueRows = await db.select().from(metafield);
  expect(definitionRows).toHaveLength(1);
  expect(definitionRows[0]?.deletedAt).not.toBeNull();
  expect(valueRows.find((row) => row.id === valueId)?.deletedAt).not.toBeNull();
  expect(
    await listMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
    })
  ).toEqual([]);
  expect(
    (await listMetafieldDefinitionsForStore(db, storeId, defaultListParams()))
      .count
  ).toBe(0);

  const recreated = await createDefinition();
  expect(recreated.valueCount).toBe(0);
});

test("lists definitions store-scoped, filtered by owner type and paginated", async () => {
  await createDefinition({ key: "material", name: "Material" });
  await createDefinition({ key: "care", name: "Care" });
  await createDefinition({
    ownerType: "customer",
    key: "tier",
    name: "Tier",
  });
  const { store2Id } = await seedSecondStore();
  await createMetafieldDefinitionForStore(db, store2Id, {
    ownerType: "product",
    namespace: "specs",
    key: "material",
    name: "Other material",
    type: "single_line_text",
  });

  const all = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    defaultListParams()
  );
  expect(all.count).toBe(3);
  expect(all.metafieldDefinitions).toHaveLength(3);

  const productOnly = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    defaultListParams(),
    { ownerType: "product" }
  );
  expect(productOnly.count).toBe(2);
  expect(
    productOnly.metafieldDefinitions.every((row) => row.ownerType === "product")
  ).toBe(true);

  const page = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    parseListParams(
      { limit: "1", offset: "1", order: "name" },
      {
        defaultLimit: 20,
        allowedOrder: ["name"],
        defaultOrder: { field: "name", direction: "asc" },
      }
    )
  );
  expect(page.count).toBe(3);
  expect(page.metafieldDefinitions).toHaveLength(1);
  expect(page.metafieldDefinitions[0]?.name).toBe("Material");
});

test("upserts, restores soft-deleted values and deletes a single value", async () => {
  const definition = await createDefinition();
  const first = await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definition.id, value: "cotton" }],
  });
  const valueId = first[0]!.id;

  const updated = await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definition.id, value: "wool" }],
  });
  expect(updated).toHaveLength(1);
  expect(updated[0]?.id).toBe(valueId);
  expect(updated[0]?.value).toBe("wool");

  expect(await deleteMetafieldValueForStore(db, storeId, valueId)).toBe(
    valueId
  );
  expect(
    await listMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
    })
  ).toEqual([]);
  await expect(
    deleteMetafieldValueForStore(db, storeId, valueId)
  ).rejects.toMatchObject({ type: "not_found" });

  const restored = await upsertMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
    values: [{ definitionId: definition.id, value: "linen" }],
  });
  expect(restored).toHaveLength(1);
  expect(restored[0]?.id).toBe(valueId);
  expect(restored[0]?.value).toBe("linen");

  const definitionWithWrongOwner = await createDefinition({
    ownerType: "product_variant",
    key: "material",
  });
  await expect(
    upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [{ definitionId: definitionWithWrongOwner.id, value: "x" }],
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const { store2Id } = await seedSecondStore();
  await expect(
    deleteMetafieldValueForStore(db, store2Id, valueId)
  ).rejects.toMatchObject({ type: "not_found" });
  expect(
    await listMetafieldsForOwner(db, store2Id, {
      ownerType: "product",
      ownerId: productId,
    })
  ).toEqual([]);
});

describe("admin metafield HTTP", () => {
  let cookie = "";

  beforeEach(async () => {
    cookie = await signUpAndSignIn("owner@example.com");
    await addStoreMember(storeId, "owner@example.com");
  });

  function req(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("cookie", cookie);
    headers.set("x-store-id", storeId);
    if (init.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    return app.request(`http://localhost/api${path}`, {
      ...init,
      headers,
    });
  }

  test("enforces auth, admin role and envelopes", async () => {
    const anonymous = await app.request(
      "http://localhost/api/metafield-definitions",
      { headers: { "x-store-id": storeId } }
    );
    expect(anonymous.status).toBe(401);

    const viewerCookie = await signUpAndSignIn("viewer@example.com");
    await addStoreMember(storeId, "viewer@example.com", "viewer");
    const viewerList = await app.request(
      "http://localhost/api/metafield-definitions",
      { headers: { cookie: viewerCookie, "x-store-id": storeId } }
    );
    expect(viewerList.status).toBe(200);
    expect(await viewerList.json()).toEqual({
      metafieldDefinitions: [],
      count: 0,
      offset: 0,
      limit: 20,
    });
    const viewerCreate = await app.request(
      "http://localhost/api/metafield-definitions",
      {
        method: "POST",
        headers: {
          cookie: viewerCookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ownerType: "product",
          namespace: "specs",
          key: "material",
          name: "Material",
          type: "single_line_text",
        }),
      }
    );
    expect(viewerCreate.status).toBe(404);

    const created = await req("/metafield-definitions", {
      method: "POST",
      body: JSON.stringify({
        ownerType: "product",
        namespace: "specs",
        key: "material",
        name: "Material",
        type: "single_line_text",
        validations: { maxLength: 20 },
        storefrontVisibility: "public",
      }),
    });
    expect(created.status).toBe(201);
    const createBody = (await created.json()) as {
      metafieldDefinition: { id: string; validations: unknown };
    };
    expect(createBody.metafieldDefinition.validations).toEqual({
      maxLength: 20,
    });
    const definitionId = createBody.metafieldDefinition.id;

    const duplicate = await req("/metafield-definitions", {
      method: "POST",
      body: JSON.stringify({
        ownerType: "product",
        namespace: "specs",
        key: "material",
        name: "Duplicate",
        type: "single_line_text",
      }),
    });
    expect(duplicate.status).toBe(409);

    const invalidIdentifier = await req("/metafield-definitions", {
      method: "POST",
      body: JSON.stringify({
        ownerType: "product",
        namespace: "Specs",
        key: "material",
        name: "Bad identifier",
        type: "single_line_text",
      }),
    });
    expect(invalidIdentifier.status).toBe(400);

    const updated = await req(`/metafield-definitions/${definitionId}`, {
      method: "POST",
      body: JSON.stringify({
        name: "Fabric",
        storefrontVisibility: "none",
      }),
    });
    expect(updated.status).toBe(200);
    expect(
      ((await updated.json()) as { metafieldDefinition: { name: string } })
        .metafieldDefinition.name
    ).toBe("Fabric");

    const list = await req(
      "/metafield-definitions?ownerType=product&limit=10&offset=0"
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      metafieldDefinitions: Array<{ id: string }>;
      count: number;
      offset: number;
      limit: number;
    };
    expect(listBody.count).toBe(1);
    expect(listBody.metafieldDefinitions[0]?.id).toBe(definitionId);
    expect(listBody.offset).toBe(0);
    expect(listBody.limit).toBe(10);

    const invalidOwner = await req("/metafield-definitions?ownerType=nope");
    expect(invalidOwner.status).toBe(400);

    const trimmedFilter = await req(
      "/metafield-definitions?namespace=%20specs%20&key=%20material%20"
    );
    expect(trimmedFilter.status).toBe(200);
    expect(
      ((await trimmedFilter.json()) as { count: number }).count
    ).toBe(1);
    const blankFilter = await req("/metafield-definitions?namespace=%20%20");
    expect(blankFilter.status).toBe(200);
    expect(((await blankFilter.json()) as { count: number }).count).toBe(1);

    const upsert = await req("/metafields", {
      method: "PUT",
      body: JSON.stringify({
        ownerType: "product",
        ownerId: productId,
        values: [{ definitionId, value: "cotton" }],
      }),
    });
    expect(upsert.status).toBe(200);
    const upsertBody = (await upsert.json()) as {
      metafields: Array<{ id: string; value: string }>;
    };
    expect(upsertBody.metafields).toHaveLength(1);
    expect(upsertBody.metafields[0]?.value).toBe("cotton");

    const badValue = await req("/metafields", {
      method: "PUT",
      body: JSON.stringify({
        ownerType: "product",
        ownerId: productId,
        values: [{ definitionId, value: 42 }],
      }),
    });
    expect(badValue.status).toBe(400);
    expect((await badValue.json()) as { type: string }).toMatchObject({
      type: "invalid_data",
    });

    const oversizedBody = await req("/metafields", {
      method: "PUT",
      body: JSON.stringify({
        ownerType: "product",
        ownerId: productId,
        values: [{ definitionId, value: "x".repeat(140 * 1024) }],
      }),
    });
    expect(oversizedBody.status).toBe(400);
    expect(
      ((await oversizedBody.json()) as { message: string }).message
    ).toContain("too large");

    const values = await req(
      `/metafields?ownerType=product&ownerId=${productId}`
    );
    expect(values.status).toBe(200);
    const valuesBody = (await values.json()) as {
      metafields: Array<{ id: string }>;
    };
    expect(valuesBody.metafields).toHaveLength(1);

    const missingQuery = await req("/metafields?ownerType=product");
    expect(missingQuery.status).toBe(400);

    const forced = await req(
      `/metafield-definitions/${definitionId}?force=true`,
      { method: "DELETE" }
    );
    expect(forced.status).toBe(200);
    expect(await forced.json()).toEqual({
      id: definitionId,
      object: "metafield_definition",
      deleted: true,
    });
  });

  test("requires force for definitions with values and scopes cross-store ids", async () => {
    const definition = await createDefinition();
    await upsertMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
      values: [{ definitionId: definition.id, value: "cotton" }],
    });
    const values = await listMetafieldsForOwner(db, storeId, {
      ownerType: "product",
      ownerId: productId,
    });

    const conflict = await req(
      `/metafield-definitions/${definition.id}`,
      { method: "DELETE" }
    );
    expect(conflict.status).toBe(409);

    const deleteValue = await req(`/metafields/${values[0]!.id}`, {
      method: "DELETE",
    });
    expect(deleteValue.status).toBe(200);
    expect(await deleteValue.json()).toEqual({
      id: values[0]!.id,
      object: "metafield",
      deleted: true,
    });

    const { store2Id } = await seedSecondStore();
    const otherDefinition = await createMetafieldDefinitionForStore(
      db,
      store2Id,
      {
        ownerType: "product",
        namespace: "specs",
        key: "material",
        name: "Other material",
        type: "single_line_text",
      }
    );
    const crossUpdate = await req(
      `/metafield-definitions/${otherDefinition.id}`,
      { method: "POST", body: JSON.stringify({ name: "Hacked" }) }
    );
    expect(crossUpdate.status).toBe(404);
    const crossDelete = await req(
      `/metafield-definitions/${otherDefinition.id}`,
      { method: "DELETE" }
    );
    expect(crossDelete.status).toBe(404);

    const list = await req("/metafield-definitions");
    const listBody = (await list.json()) as {
      metafieldDefinitions: Array<{ id: string }>;
    };
    expect(
      listBody.metafieldDefinitions.some((row) => row.id === otherDefinition.id)
    ).toBe(false);
  });
});
