import { beforeEach, describe, expect, test } from "vitest";

import {
  createStoreForUser,
  currency,
  getStoreById,
  updateStoreForUser,
} from "../../packages/commerce/src/index.ts";
import {
  createStoreSchema,
  updateStoreSchema,
} from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
  await testDb().insert(currency).values({
    code: "usd",
    symbol: "$",
    symbolNative: "$",
    name: "US Dollar",
    decimalDigits: 2,
  });
});

describe("updateStoreForUser", () => {
  test("clears the domain when an explicit empty string is sent", async () => {
    const db = testDb();
    const created = await createStoreForUser(
      db,
      "user_owner",
      createStoreSchema.parse({
        name: "Existing",
        handle: "existing",
        domain: "shop.example.com",
      })
    );
    expect(created.domain).toBe("shop.example.com");

    await updateStoreForUser(
      db,
      created.id,
      updateStoreSchema.parse({ domain: "" })
    );

    const updated = await getStoreById(db, created.id);
    expect(updated.domain).toBeNull();
  });
});
