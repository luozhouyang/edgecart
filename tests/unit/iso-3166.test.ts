import { test } from "vitest";
import assert from "node:assert/strict";

import {
  ISO_3166_COUNTRIES,
  getIso3166Country,
  CommerceError,
} from "../../packages/commerce-core/src/index.ts";
import type { CommerceDatabase } from "../../packages/commerce-core/src/index.ts";

import { createRegionForStore } from "../../packages/commerce-sales/src/index.ts";
import { createRegionSchema } from "../../packages/api-schemas/src/index.ts";

test("ISO 3166-1 dictionary covers the officially assigned alpha-2 codes", () => {
  const entries = Object.values(ISO_3166_COUNTRIES);

  assert.ok(entries.length >= 240, `only ${entries.length} entries`);
  assert.equal(entries.length, Object.keys(ISO_3166_COUNTRIES).length);

  for (const entry of entries) {
    assert.match(entry.iso2, /^[A-Z]{2}$/);
    assert.match(entry.iso3, /^[A-Z]{3}$/);
    assert.match(entry.numCode, /^\d{3}$/);
    assert.ok(entry.name.length > 0, `${entry.iso2} has no name`);
    assert.equal(ISO_3166_COUNTRIES[entry.iso2], entry);
  }
});

test("ISO 3166-1 dictionary has unique alpha-3 and numeric codes", () => {
  const iso3 = new Set<string>();
  const numCodes = new Set<string>();

  for (const entry of Object.values(ISO_3166_COUNTRIES)) {
    assert.ok(!iso3.has(entry.iso3), `duplicate iso3: ${entry.iso3}`);
    assert.ok(
      !numCodes.has(entry.numCode),
      `duplicate numeric code: ${entry.numCode}`
    );
    iso3.add(entry.iso3);
    numCodes.add(entry.numCode);
  }

  const entryCount = Object.keys(ISO_3166_COUNTRIES).length;
  assert.equal(iso3.size, entryCount);
  assert.equal(numCodes.size, entryCount);
});

test("ISO 3166-1 dictionary contains canonical sample entries", () => {
  assert.deepEqual(getIso3166Country("US"), {
    iso2: "US",
    iso3: "USA",
    numCode: "840",
    name: "United States",
  });
  assert.deepEqual(getIso3166Country("GB"), {
    iso2: "GB",
    iso3: "GBR",
    numCode: "826",
    name: "United Kingdom",
  });
  assert.deepEqual(getIso3166Country("DE"), {
    iso2: "DE",
    iso3: "DEU",
    numCode: "276",
    name: "Germany",
  });
  assert.deepEqual(getIso3166Country("JP"), {
    iso2: "JP",
    iso3: "JPN",
    numCode: "392",
    name: "Japan",
  });
  assert.deepEqual(getIso3166Country("CN"), {
    iso2: "CN",
    iso3: "CHN",
    numCode: "156",
    name: "China",
  });
});

test("getIso3166Country upper-cases lookups and rejects unknown codes", () => {
  assert.equal(getIso3166Country("us")?.iso3, "USA");
  assert.equal(getIso3166Country("gb")?.numCode, "826");
  assert.equal(getIso3166Country("XX"), undefined);
  // GB is the officially assigned code; UK is only a user-assigned alias.
  assert.equal(getIso3166Country("UK"), undefined);
  assert.equal(getIso3166Country(""), undefined);
});

/**
 * The fake only answers the currency lookup; the generic boundary assertion
 * stands in for the D1 client the service is typed against.
 */
function asCommerceDatabase<T>(value: object): T {
  return value as T;
}

test("region creation rejects an unknown country code before writing", async () => {
  // Only the currency existence check runs before country validation, so a
  // minimal fake is enough to prove the request fails without touching D1.
  const db = asCommerceDatabase<CommerceDatabase>({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ code: "usd" }],
        }),
      }),
    }),
  });

  await assert.rejects(
    createRegionForStore(
      db,
      "store_test",
      createRegionSchema.parse({
        name: "North America",
        currency_code: "usd",
        countries: ["us", "xx"],
      })
    ),
    (error) => {
      assert.ok(error instanceof CommerceError);
      assert.equal(error.type, "invalid_data");
      assert.equal(error.message, "Unknown country code: XX");
      return true;
    }
  );
});
