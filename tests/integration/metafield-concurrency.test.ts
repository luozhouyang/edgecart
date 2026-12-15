import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import {
  createMetafieldDefinitionForStore,
  deleteMetafieldDefinitionForStore,
  deleteMetafieldValueForStore,
  listMetafieldDefinitionsForStore,
  listMetafieldsForOwner,
  metafield,
  metafieldDefinition,
  parseListParams,
  updateMetafieldDefinitionForStore,
  upsertMetafieldsForOwner,
} from "../../packages/commerce/src/index.ts";
import type { CommerceDatabase } from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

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

const defaultListParams = () =>
  parseListParams(
    {},
    {
      defaultLimit: 20,
      allowedOrder: ["created_at", "updated_at", "name", "namespace", "key"],
      defaultOrder: { field: "created_at", direction: "desc" },
    }
  );

function createDefinition(
  overrides: Partial<Parameters<typeof createMetafieldDefinitionForStore>[2]> = {}
) {
  return createMetafieldDefinitionForStore(db, storeId, {
    ownerType: "product",
    namespace: "specs",
    key: "material",
    name: "Material",
    type: "single_line_text",
    storefrontVisibility: "none",
    ...overrides,
  });
}

function updateDefinition(
  definitionId: string,
  input: Parameters<typeof updateMetafieldDefinitionForStore>[3],
  database: CommerceDatabase = db
) {
  return updateMetafieldDefinitionForStore(database, storeId, definitionId, input);
}

function upsertValues(
  values: Array<{ definitionId: string; value: unknown }>,
  database: CommerceDatabase = db
) {
  return upsertMetafieldsForOwner(database, storeId, {
    ownerType: "product",
    ownerId: productId,
    values,
  });
}

function listValues() {
  return listMetafieldsForOwner(db, storeId, {
    ownerType: "product",
    ownerId: productId,
  });
}

async function listDefinitions() {
  const result = await listMetafieldDefinitionsForStore(
    db,
    storeId,
    defaultListParams()
  );
  return result.metafieldDefinitions;
}

async function rawValues() {
  return await db.select().from(metafield);
}

async function rawDefinitions() {
  return await db.select().from(metafieldDefinition);
}

/**
 * Pauses the first D1 batch reached through the returned proxy before it
 * executes, so a caller can finish its pre-reads and another writer can commit
 * before the paused batch runs.
 */
function pauseBatch(database: CommerceDatabase) {
  let markArrived!: () => void;
  let release!: () => void;
  let reached = false;
  const arrived = new Promise<void>((resolve) => {
    markArrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "batch") {
        return async (items: unknown[]) => {
          if (!reached) {
            reached = true;
            markArrived();
            await gate;
          }
          return await target.batch(items as never);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as CommerceDatabase;
  return { proxy, arrived, release };
}

function capture<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ status: "fulfilled" as const, value }),
    (reason) => ({ status: "rejected" as const, reason })
  );
}

describe("metafield writer concurrency", () => {
  test("paused definition update loses to a concurrent value upsert and rolls back normalization", async () => {
    const definition = await createDefinition({
      key: "message",
      name: "Message",
      type: "multi_line_text",
    });
    await upsertValues([
      { definitionId: definition.id, value: "  cotton\n " },
    ]);

    const paused = pauseBatch(db);
    const pendingUpdate = capture(
      updateDefinition(
        definition.id,
        {
          type: "single_line_text",
          validations: { choices: ["cotton"] },
        },
        paused.proxy
      )
    );
    // The definition update has read the definition and value, validated them,
    // and built its normalization batch, but has not committed it yet.
    await paused.arrived;

    await upsertValues([
      { definitionId: definition.id, value: "  wool\n " },
    ]);

    paused.release();
    const result = await pendingUpdate;
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toMatchObject({ type: "conflict", status: 409 });
    }

    const definitions = await listDefinitions();
    expect(definitions).toHaveLength(1);
    expect(definitions[0]).toMatchObject({
      id: definition.id,
      type: "multi_line_text",
      validations: null,
    });
    const values = await listValues();
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({
      type: "multi_line_text",
      value: "  wool\n ",
    });
    expect((await rawValues())[0]?.value).toBe("  wool\n ");

    // A retry reads the fresh definition version and normalizes atomically.
    const retried = await updateDefinition(definition.id, {
      type: "single_line_text",
      validations: { choices: ["wool"] },
    });
    expect(retried).toMatchObject({
      type: "single_line_text",
      validations: { choices: ["wool"] },
      valueCount: 1,
    });
    expect((await listValues())[0]?.value).toBe("wool");
    expect((await rawValues())[0]?.value).toBe("wool");
  });

  test("paused value upsert loses to a concurrent narrowing rule change", async () => {
    const definition = await createDefinition({ key: "fabric", name: "Fabric" });
    await upsertValues([{ definitionId: definition.id, value: "cotton" }]);

    const paused = pauseBatch(db);
    const pendingUpsert = capture(
      upsertValues(
        [{ definitionId: definition.id, value: "wool" }],
        paused.proxy
      )
    );
    await paused.arrived;

    const updated = await updateDefinition(definition.id, {
      validations: { choices: ["cotton"] },
    });
    expect(updated).toMatchObject({ validations: { choices: ["cotton"] } });

    paused.release();
    const result = await pendingUpsert;
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toMatchObject({ type: "conflict", status: 409 });
    }

    const definitions = await listDefinitions();
    expect(definitions[0]).toMatchObject({
      id: definition.id,
      validations: { choices: ["cotton"] },
    });
    expect((await listValues())[0]).toMatchObject({ value: "cotton" });
    expect((await rawValues())[0]?.value).toBe("cotton");

    // Retrying against the new rules succeeds without a stale conflict.
    await expect(
      upsertValues([{ definitionId: definition.id, value: "cotton" }])
    ).resolves.toHaveLength(1);
  });

  test("multi-definition upsert rolls back every value when one definition changes concurrently", async () => {
    const material = await createDefinition({ key: "material", name: "Material" });
    const color = await createDefinition({ key: "color", name: "Color" });

    const paused = pauseBatch(db);
    const pendingUpsert = capture(
      upsertValues(
        [
          { definitionId: material.id, value: "cotton" },
          { definitionId: color.id, value: "blue" },
        ],
        paused.proxy
      )
    );
    await paused.arrived;

    await updateDefinition(color.id, {
      validations: { choices: ["red"] },
    });

    paused.release();
    const result = await pendingUpsert;
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toMatchObject({ type: "conflict", status: 409 });
    }

    // The first definition's CAS and value insert ran before the second CAS
    // missed, but the sentinel rolled the whole batch back.
    expect(await rawValues()).toHaveLength(0);
    expect(await listValues()).toEqual([]);
    const definitions = await listDefinitions();
    expect(
      definitions.find((row) => row.id === color.id)?.validations
    ).toEqual({ choices: ["red"] });

    const retried = await upsertValues([
      { definitionId: material.id, value: "cotton" },
      { definitionId: color.id, value: "red" },
    ]);
    expect(retried).toHaveLength(2);
    expect(
      Object.fromEntries(retried.map((row) => [row.key, row.value]))
    ).toEqual({ material: "cotton", color: "red" });
  });

  test("paused upsert cannot insert a value under a concurrently deleted definition", async () => {
    const definition = await createDefinition();

    const paused = pauseBatch(db);
    const pendingUpsert = capture(
      upsertValues(
        [{ definitionId: definition.id, value: "cotton" }],
        paused.proxy
      )
    );
    await paused.arrived;

    expect(await deleteMetafieldDefinitionForStore(db, storeId, definition.id)).toBe(
      definition.id
    );

    paused.release();
    const result = await pendingUpsert;
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toMatchObject({ type: "conflict", status: 409 });
    }

    expect(await rawValues()).toHaveLength(0);
    expect((await rawDefinitions())[0]?.deletedAt).not.toBeNull();
    expect(await listValues()).toEqual([]);
  });

  test("paused upsert cannot restore a soft-deleted value after its definition is deleted", async () => {
    const definition = await createDefinition();
    const [value] = await upsertValues([
      { definitionId: definition.id, value: "cotton" },
    ]);
    await deleteMetafieldValueForStore(db, storeId, value!.id);

    const paused = pauseBatch(db);
    const pendingUpsert = capture(
      upsertValues(
        [{ definitionId: definition.id, value: "linen" }],
        paused.proxy
      )
    );
    await paused.arrived;

    // The value is soft-deleted, so the non-force definition delete succeeds.
    expect(await deleteMetafieldDefinitionForStore(db, storeId, definition.id)).toBe(
      definition.id
    );

    paused.release();
    const result = await pendingUpsert;
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toMatchObject({ type: "conflict", status: 409 });
    }

    const rows = await rawValues();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: value!.id, value: "cotton" });
    expect(rows[0]?.deletedAt).not.toBeNull();
    expect((await rawDefinitions())[0]?.deletedAt).not.toBeNull();
    expect(await listValues()).toEqual([]);
  });

  test("paused upsert cannot restore a value after a force delete with active values", async () => {
    const definition = await createDefinition();
    const [value] = await upsertValues([
      { definitionId: definition.id, value: "cotton" },
    ]);

    const paused = pauseBatch(db);
    const pendingUpsert = capture(
      upsertValues(
        [{ definitionId: definition.id, value: "wool" }],
        paused.proxy
      )
    );
    await paused.arrived;

    await deleteMetafieldDefinitionForStore(db, storeId, definition.id, true);

    paused.release();
    const result = await pendingUpsert;
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toMatchObject({ type: "conflict", status: 409 });
    }

    const rows = await rawValues();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: value!.id, value: "cotton" });
    expect(rows[0]?.deletedAt).not.toBeNull();
    expect((await rawDefinitions())[0]?.deletedAt).not.toBeNull();
    expect(await listValues()).toEqual([]);
  });
});

const sequentialScenarios: Array<{
  name: string;
  steps: Array<(definitionId: string) => Promise<unknown>>;
  expectedValues: string[];
}> = [
  {
    name: "value upsert before and after metadata updates",
    steps: [
      (id) => upsertValues([{ definitionId: id, value: "cotton" }]),
      (id) => updateDefinition(id, { name: "Fabric" }),
      (id) => upsertValues([{ definitionId: id, value: "cotton" }]),
      (id) => updateDefinition(id, { description: "Primary fabric" }),
    ],
    expectedValues: ["cotton"],
  },
  {
    name: "value upsert before and after narrowing rules that accept it",
    steps: [
      (id) => upsertValues([{ definitionId: id, value: "cotton" }]),
      (id) =>
        updateDefinition(id, {
          validations: { choices: ["cotton", "wool"] },
        }),
      (id) => upsertValues([{ definitionId: id, value: "wool" }]),
      (id) =>
        updateDefinition(id, {
          validations: { choices: ["wool"] },
        }),
    ],
    expectedValues: ["wool"],
  },
  {
    name: "rules change, soft-deleted value restore, then metadata update",
    steps: [
      async (id) => {
        const [value] = await upsertValues([
          { definitionId: id, value: "cotton" },
        ]);
        await deleteMetafieldValueForStore(db, storeId, value!.id);
      },
      (id) => updateDefinition(id, { validations: { maxLength: 20 } }),
      (id) => upsertValues([{ definitionId: id, value: "  linen  " }]),
      (id) => updateDefinition(id, { name: "Material updated" }),
    ],
    expectedValues: ["linen"],
  },
  {
    name: "rapid repeated metadata updates and upserts",
    steps: [
      ...Array.from({ length: 5 }, (_, index) => (id: string) =>
        updateDefinition(id, { description: `edit ${index}` })
      ),
      ...Array.from({ length: 5 }, (_, index) => (id: string) =>
        upsertValues([{ definitionId: id, value: `value_${index}` }])
      ),
    ],
    expectedValues: ["value_4"],
  },
];

describe("metafield sequential writers", () => {
  test.each(sequentialScenarios)(
    "$name never spuriously conflicts",
    async ({ steps, expectedValues }) => {
      const definition = await createDefinition();
      for (const step of steps) {
        await step(definition.id);
      }
      const values = await listValues();
      expect(values.map((row) => row.value)).toEqual(expectedValues);
      expect(
        (await db
          .select()
          .from(metafieldDefinition)
          .where(eq(metafieldDefinition.id, definition.id)))[0]?.deletedAt
      ).toBeNull();
    }
  );
});
