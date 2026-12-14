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

function keyFor(file: string, owner = storeId): string {
  return `stores/${owner}/${file}`;
}

function pngBytes(): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));
}

test("records an upload and lists it per store", async () => {
  const key = keyFor("a.png");
  const row = await recordUploadedObject(db, {
    storeId,
    r2Key: key,
    contentType: "image/png",
    size: 42,
    sha256: "abc",
  });
  expect(row.url).toBe(`/api/uploads/${storeId}/a.png`);
  expect(row.storeId).toBe(storeId);
  expect(row.deletedAt).toBeNull();

  const rows = await listUploadObjectsForStore(db, storeId, 10);
  expect(rows.map((entry: any) => entry.r2Key)).toContain(key);
  expect(rows[0]?.url).toBe(`/api/uploads/${storeId}/a.png`);
});

test("rejects an upload key outside the store's object prefix", async () => {
  await expect(
    recordUploadedObject(db, {
      storeId,
      r2Key: "other-store/a.png",
      contentType: "image/png",
      size: 1,
      sha256: "abc",
    })
  ).rejects.toThrow(/stores\//);

  await expect(
    recordUploadedObject(db, {
      storeId,
      r2Key: "stores/str_other/a.png",
      contentType: "image/png",
      size: 1,
      sha256: "abc",
    })
  ).rejects.toThrow(/stores\//);
});

test("lists only the selected store's uploads, newest first", async () => {
  await db.insert(store).values({
    id: "str_other",
    name: "Other store",
    handle: "other-store",
  });
  await recordUploadedObject(db, {
    storeId,
    r2Key: keyFor("first.png"),
    contentType: "image/png",
    size: 1,
    sha256: "a",
  });
  await recordUploadedObject(db, {
    storeId,
    r2Key: keyFor("second.png"),
    contentType: "image/png",
    size: 2,
    sha256: "b",
  });
  await recordUploadedObject(db, {
    storeId: "str_other",
    r2Key: keyFor("other.png", "str_other"),
    contentType: "image/png",
    size: 3,
    sha256: "c",
  });

  const rows = await listUploadObjectsForStore(db, storeId, 10);
  expect(rows.map((entry: any) => entry.r2Key)).toEqual([
    keyFor("second.png"),
    keyFor("first.png"),
  ]);
});

test("POST /api/uploads registers the prefixed key and public URL", async () => {
  const res = await app.request("http://localhost/api/uploads", {
    method: "POST",
    headers: {
      cookie,
      "x-store-id": storeId,
      "content-type": "image/png",
    },
    body: pngBytes(),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    upload: { key: string; url: string };
  };
  expect(body.upload.key.startsWith(keyFor(""))).toBe(true);
  expect(body.upload.url).toBe(
    `/api/uploads/${storeId}/${body.upload.key.split("/").pop()}`
  );

  const rows = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.storeId, storeId));
  expect(rows).toHaveLength(1);
  expect(rows[0]?.r2Key).toBe(body.upload.key);
  expect(rows[0]?.url).toBe(body.upload.url);
});
