import { beforeEach, describe, expect, test } from "vitest";
import app from "../../apps/edgecart/src/server/app.ts";
import {
  createStoreForUser,
  createStoreLocaleForStore,
  getStoreById,
  listStoreLocalesForStore,
  setDefaultStoreLocaleForStore,
  storeLocale,
} from "../../packages/commerce/src/index.ts";
import { createStoreSchema } from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: any;
let cookie = "";
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  await seeded.db.insert(storeLocale).values({
    id: "loc_en",
    storeId,
    localeCode: "en",
    isDefault: true,
  });
  cookie = await signUpAndSignIn("owner@example.com");
  await addStoreMember(storeId, "owner@example.com");
});

function req(path: string, init: RequestInit = {}) {
  return app.request(`http://localhost${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
      Cookie: cookie,
      "x-store-id": storeId,
      ...(init.headers ?? {}),
    },
  });
}

describe("store locales", () => {
  test("adds a locale and switches the default", async () => {
    const created = await req("/api/store-locales", {
      method: "POST",
      body: JSON.stringify({ localeCode: "fr" }),
    });
    expect(created.status).toBe(201);
    const fr = (await created.json() as any).locale;
    expect(fr.isDefault).toBe(false);

    expect(
      (await req(`/api/store-locales/${fr.id}/default`, { method: "POST" }))
        .status
    ).toBe(200);

    const list = await req("/api/store-locales");
    const locales = (await list.json() as any).locales;
    expect(locales.find((l: any) => l.localeCode === "fr").isDefault).toBe(
      true
    );
    expect(locales.find((l: any) => l.localeCode === "en").isDefault).toBe(
      false
    );
  });

  test("new stores start with exactly one default locale", async () => {
    const created = await createStoreForUser(
      db,
      "user_creator",
      createStoreSchema.parse({ name: "Second store", handle: "second-store" })
    );

    const locales = await listStoreLocalesForStore(db, created.id);
    expect(locales).toHaveLength(1);
    expect(locales[0]?.isDefault).toBe(true);
  });

  test("getStoreById lists the default locale first", async () => {
    const fr = await createStoreLocaleForStore(db, storeId, "fr");
    await setDefaultStoreLocaleForStore(db, storeId, fr.id);

    const store = await getStoreById(db, storeId);
    expect(store.supportedLocales.map((locale) => locale.localeCode)).toEqual([
      "fr",
      "en",
    ]);
    expect(store.supportedLocales[0]?.isDefault).toBe(true);
  });

  test("refuses to delete the default locale", async () => {
    const locales = (
      (await (await req("/api/store-locales")).json()) as any
    ).locales;
    const en = locales.find((l: any) => l.localeCode === "en");
    const res = await req(`/api/store-locales/${en.id}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(409);
  });
});
