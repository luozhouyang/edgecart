import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  listUploadObjectsForStore,
  recordUploadedObject,
} from "../../packages/commerce-observability/src/index.ts";
import { store, uploadObject } from "../../packages/commerce-core/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const EMAIL = "upload-objects@example.com";
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0ZkAAAAASUVORK5CYII=";

let db: any;
let storeId = "";
let cookie = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  cookie = await signUpAndSignIn(EMAIL);
  await addStoreMember(storeId, EMAIL);
});

function pngBytes(): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));
}

test("records an upload and lists it per store", async () => {
  const row = await recordUploadedObject(db, {
    storeId,
    r2Key: "str_test/a.png",
    contentType: "image/png",
    size: 42,
    sha256: "abc",
  });
  expect(row.url).toBe(`/api/uploads/${storeId}/a.png`);
  expect(row.storeId).toBe(storeId);
  expect(row.deletedAt).toBeNull();

  const rows = await listUploadObjectsForStore(db, storeId, 10);
  expect(rows.map((entry: any) => entry.r2Key)).toContain("str_test/a.png");
  expect(rows[0]?.url).toBe(`/api/uploads/${storeId}/a.png`);
});

test("lists only the selected store's uploads, newest first", async () => {
  await db.insert(store).values({
    id: "str_other",
    name: "Other store",
    handle: "other-store",
  });
  await recordUploadedObject(db, {
    storeId,
    r2Key: "stores/a/first.png",
    contentType: "image/png",
    size: 1,
    sha256: "a",
  });
  await recordUploadedObject(db, {
    storeId,
    r2Key: "stores/a/second.png",
    contentType: "image/png",
    size: 2,
    sha256: "b",
  });
  await recordUploadedObject(db, {
    storeId: "str_other",
    r2Key: "stores/b/other.png",
    contentType: "image/png",
    size: 3,
    sha256: "c",
  });

  const rows = await listUploadObjectsForStore(db, storeId, 10);
  expect(rows.map((entry: any) => entry.r2Key)).toEqual([
    "stores/a/second.png",
    "stores/a/first.png",
  ]);
});
