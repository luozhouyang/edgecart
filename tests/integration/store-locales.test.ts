import { beforeEach, describe, expect, test } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import app from "../../apps/edgecart/src/server/app.ts";
import {
  createStoreForUser,
  createStoreLocaleForStore,
  deleteStoreLocaleForStore,
  getStoreById,
  listStoreLocalesForStore,
  outboxEvent,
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

    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, created.id),
          eq(outboxEvent.eventType, "store_locale.created")
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.aggregateId).toBe(locales[0]?.id);
    expect(events[0]?.payload).toMatchObject({
      store_id: created.id,
      id: locales[0]?.id,
      locale_code: "en-US",
      is_default: true,
    });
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

  test("normalizes BCP-47 tags and rejects invalid ones", async () => {
    const created = await req("/api/store-locales", {
      method: "POST",
      body: JSON.stringify({ localeCode: "fr-fr" }),
    });
    expect(created.status).toBe(201);
    expect((await created.json() as any).locale.localeCode).toBe("fr-FR");

    const unchanged = await req("/api/store-locales", {
      method: "POST",
      body: JSON.stringify({ localeCode: "en-US" }),
    });
    expect(unchanged.status).toBe(201);
    expect((await unchanged.json() as any).locale.localeCode).toBe("en-US");

    for (const localeCode of ["en_US", "not a locale", "x"]) {
      const invalid = await req("/api/store-locales", {
        method: "POST",
        body: JSON.stringify({ localeCode }),
      });
      expect(invalid.status, localeCode).toBe(400);
    }
  });

  test("emits store-locale outbox events with store-scoped payloads", async () => {
    const fr = await createStoreLocaleForStore(db, storeId, "fr-fr");
    expect(fr.localeCode).toBe("fr-FR");
    await setDefaultStoreLocaleForStore(db, storeId, fr.id);
    const de = await createStoreLocaleForStore(db, storeId, "de-de");
    await deleteStoreLocaleForStore(db, storeId, de.id);

    const events = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.storeId, storeId))
      .orderBy(asc(outboxEvent.createdAt), asc(outboxEvent.id));

    expect(events).toHaveLength(4);
    const created = events.filter(
      (event: any) => event.eventType === "store_locale.created"
    );
    expect(created.map((event: any) => event.payload.locale_code).sort())
      .toEqual(["de-DE", "fr-FR"]);
    const [frCreated] = created.filter(
      (event: any) => event.aggregateId === fr.id
    );
    expect(frCreated?.payload).toMatchObject({
      store_id: storeId,
      id: fr.id,
      locale_code: "fr-FR",
      is_default: false,
    });

    const changed = events.filter(
      (event: any) => event.eventType === "store_locale.default_changed"
    );
    expect(changed).toHaveLength(1);
    expect(changed[0]?.aggregateId).toBe(fr.id);
    expect(changed[0]?.payload).toMatchObject({
      store_id: storeId,
      id: fr.id,
      locale_code: "fr-FR",
      is_default: true,
    });

    const deleted = events.filter(
      (event: any) => event.eventType === "store_locale.deleted"
    );
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.aggregateId).toBe(de.id);
    expect(deleted[0]?.payload).toMatchObject({
      store_id: storeId,
      id: de.id,
      locale_code: "de-DE",
    });
  });

  test("setting the already-default locale is a no-op", async () => {
    const en = await db
      .select()
      .from(storeLocale)
      .where(
        and(eq(storeLocale.storeId, storeId), eq(storeLocale.isDefault, true))
      )
      .limit(1);

    const res = await req(`/api/store-locales/${en[0]!.id}/default`, {
      method: "POST",
    });
    expect(res.status).toBe(200);

    const events = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.storeId, storeId));
    expect(events).toHaveLength(0);
  });

  test("rejects a locale that differs only by case", async () => {
    await db.insert(storeLocale).values({
      id: "loc_legacy_fr",
      storeId,
      localeCode: "fr-fr",
      isDefault: false,
    });

    await expect(
      createStoreLocaleForStore(db, storeId, "fr-FR")
    ).rejects.toMatchObject({ type: "conflict", status: 409 });

    const rows = await db
      .select()
      .from(storeLocale)
      .where(eq(storeLocale.storeId, storeId));
    expect(
      rows.filter(
        (row: any) => row.localeCode.toLowerCase() === "fr-fr"
      )
    ).toHaveLength(1);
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
