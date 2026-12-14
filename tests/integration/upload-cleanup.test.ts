import { eq } from "drizzle-orm";
import { beforeEach, expect, test, vi } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  cleanupOrphanUploads,
  recordUploadedObject,
} from "../../packages/commerce-observability/src/index.ts";
import {
  productImage,
  uploadObject,
} from "../../packages/commerce-core/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const EMAIL = "upload-cleanup@example.com";

let db: any;
let storeId = "";
let productId = "";
let cookie = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  productId = seeded.productId;
  cookie = await signUpAndSignIn(EMAIL);
  await addStoreMember(storeId, EMAIL);
});

async function recordOld(key: string) {
  const row = await recordUploadedObject(db, {
    storeId,
    r2Key: key,
    contentType: "image/png",
    size: 1,
    sha256: key,
  });
  await db
    .update(uploadObject)
    .set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
    .where(eq(uploadObject.id, row.id));
  return row;
}

test("deletes unreferenced objects older than 24h and keeps fresh ones", async () => {
  const old = await recordOld("a.png");
  const fresh = await recordUploadedObject(db, {
    storeId,
    r2Key: "b.png",
    contentType: "image/png",
    size: 1,
    sha256: "b",
  });

  const bucket = {
    delete: vi.fn(async () => undefined),
  } as unknown as R2Bucket;

  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 1, deleted: 1, kept: 0 });
  expect(bucket.delete).toHaveBeenCalledWith("a.png");

  const oldRow = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, old.id));
  expect(oldRow[0]?.deletedAt).toBeInstanceOf(Date);

  const freshRow = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, fresh.id));
  expect(freshRow[0]?.deletedAt).toBeNull();
});

test("keeps old objects that a product image still references", async () => {
  const key = "stores/str_test/referenced.png";
  const row = await recordOld(key);
  await db.insert(productImage).values({
    id: "img_upload_cleanup",
    storeId,
    productId,
    url: `/api/uploads/${storeId}/referenced.png`,
  });

  const bucket = {
    delete: vi.fn(async () => undefined),
  } as unknown as R2Bucket;

  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 1, deleted: 0, kept: 1 });
  expect(bucket.delete).not.toHaveBeenCalled();

  const kept = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, row.id));
  expect(kept[0]?.deletedAt).toBeNull();
});

test("already deleted objects are not scanned again", async () => {
  const row = await recordOld("done.png");
  await db
    .update(uploadObject)
    .set({ deletedAt: new Date() })
    .where(eq(uploadObject.id, row.id));

  const bucket = {
    delete: vi.fn(async () => undefined),
  } as unknown as R2Bucket;

  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
});

test("POST /api/uploads/cleanup runs the same cleanup for the store", async () => {
  const old = await recordOld("http-old.png");
  const fresh = await recordUploadedObject(db, {
    storeId,
    r2Key: "http-fresh.png",
    contentType: "image/png",
    size: 1,
    sha256: "fresh",
  });

  const res = await app.request("http://localhost/api/uploads/cleanup", {
    method: "POST",
    headers: { cookie, "x-store-id": storeId },
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    cleanup: { scanned: number; deleted: number; kept: number };
  };
  expect(body.cleanup).toEqual({ scanned: 1, deleted: 1, kept: 0 });

  const rows = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.storeId, storeId));
  const byKey = new Map(rows.map((entry: any) => [entry.r2Key, entry]));
  expect((byKey.get("http-old.png") as any)?.deletedAt).toBeInstanceOf(Date);
  expect((byKey.get("http-fresh.png") as any)?.deletedAt).toBeNull();
  expect(old.id).toBeTruthy();
  expect(fresh.id).toBeTruthy();
});
