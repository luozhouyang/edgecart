import { eq } from "drizzle-orm";
import { beforeEach, expect, test, vi } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  cleanupOrphanUploads,
  recordUploadedObject,
  UPLOAD_CLEANUP_BATCH,
} from "../../packages/commerce-observability/src/index.ts";
import {
  inventoryItem,
  outboxEvent,
  product,
  productImage,
  productVariant,
  store,
  uploadObject,
} from "../../packages/commerce-core/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const EMAIL = "upload-cleanup@example.com";

let db: any;
let storeId = "";
let productId = "";
let variantId = "";
let cookie = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  productId = seeded.productId;
  variantId = seeded.variantId;
  cookie = await signUpAndSignIn(EMAIL);
  await addStoreMember(storeId, EMAIL);
});

function keyFor(file: string): string {
  return `stores/${storeId}/${file}`;
}

async function recordUpload(
  file: string,
  createdAt?: Date
): Promise<any> {
  const row = await recordUploadedObject(db, {
    storeId,
    r2Key: keyFor(file),
    contentType: "image/png",
    size: 1,
    sha256: file,
  });
  if (createdAt) {
    await db
      .update(uploadObject)
      .set({ createdAt })
      .where(eq(uploadObject.id, row.id));
  }
  return row;
}

async function recordOld(file: string): Promise<any> {
  return recordUpload(file, new Date(Date.now() - 25 * 3600_000));
}

function fakeBucket(remove: () => Promise<void> = async () => undefined) {
  return {
    delete: vi.fn(remove),
  } as unknown as R2Bucket;
}

test("deletes unreferenced objects older than 24h and keeps fresh ones", async () => {
  const old = await recordOld("a.png");
  const fresh = await recordUpload("b.png");

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 1, deleted: 1, kept: 0 });
  expect(bucket.delete).toHaveBeenCalledWith(keyFor("a.png"));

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

  const events = await db
    .select()
    .from(outboxEvent)
    .where(eq(outboxEvent.storeId, storeId));
  expect(
    events.filter(
      (event: any) => event.eventType === "upload.cleanup_completed"
    )
  ).toEqual([
    expect.objectContaining({
      aggregateType: "upload",
      aggregateId: storeId,
      payload: expect.objectContaining({
        store_id: storeId,
        scanned: 1,
        deleted: 1,
        kept: 0,
      }),
    }),
  ]);
});

test("dry-run reports eligible candidates without deleting or mutating rows", async () => {
  const old = await recordOld("dry-run.png");
  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(
    db,
    bucket,
    new Date(),
    50,
    undefined,
    { dryRun: true }
  );
  expect(result).toEqual({ scanned: 1, deleted: 0, kept: 1 });
  expect(bucket.delete).not.toHaveBeenCalled();
  const [row] = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, old.id));
  expect(row?.deletedAt).toBeNull();
  const events = await db
    .select()
    .from(outboxEvent)
    .where(eq(outboxEvent.storeId, storeId));
  expect(
    events.find(
      (event: any) => event.eventType === "upload.cleanup_completed"
    )?.payload
  ).toMatchObject({ scanned: 1, deleted: 0, kept: 1, dry_run: true });
});

test("keeps an old upload referenced by the store logo", async () => {
  const row = await recordOld("logo.png");
  await db
    .update(store)
    .set({ logoUrl: row.url })
    .where(eq(store.id, storeId));

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
  expect(bucket.delete).not.toHaveBeenCalled();

  const kept = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, row.id));
  expect(kept[0]?.deletedAt).toBeNull();
});

test("matches absolute upload URLs by pathname", async () => {
  // A reference may store the fully qualified URL while the upload row keeps
  // the app path; the sweep must compare the `/api/uploads/...` part.
  const referenced = await recordOld("absolute-logo.png");
  await db
    .update(store)
    .set({ logoUrl: `https://shop.example.com${referenced.url}` })
    .where(eq(store.id, storeId));

  // The candidate itself may also carry an absolute URL from an older writer.
  const absoluteCandidate = await recordOld("absolute-candidate.png");
  await db
    .update(uploadObject)
    .set({ url: `https://cdn.example.com${absoluteCandidate.url}` })
    .where(eq(uploadObject.id, absoluteCandidate.id));
  await db.insert(productImage).values({
    id: "img_absolute_candidate",
    storeId,
    productId,
    url: absoluteCandidate.url,
  });

  const orphan = await recordOld("relative-orphan.png");

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 1, deleted: 1, kept: 0 });
  expect(bucket.delete).toHaveBeenCalledWith(orphan.r2Key);
  expect(bucket.delete).not.toHaveBeenCalledWith(referenced.r2Key);

  for (const row of [referenced, absoluteCandidate]) {
    const [kept] = await db
      .select()
      .from(uploadObject)
      .where(eq(uploadObject.id, row.id));
    expect(kept?.deletedAt).toBeNull();
  }
});

test("strips query strings and fragments before matching upload URLs", async () => {
  const absoluteQuery = await recordOld("absolute-query.png");
  await db
    .update(store)
    .set({ logoUrl: `https://shop.example.com${absoluteQuery.url}?v=1` })
    .where(eq(store.id, storeId));

  const relativeFragment = await recordOld("relative-fragment.png");
  await db
    .update(product)
    .set({ thumbnail: `${relativeFragment.url}#frag` })
    .where(eq(product.id, productId));

  const relativeQuery = await recordOld("relative-query.png");
  await db.insert(productImage).values({
    id: "img_relative_query",
    storeId,
    productId,
    url: `${relativeQuery.url}?v=2`,
  });

  // A non-upload URL that merely mentions the marker in its query must not
  // protect an orphan.
  const orphan = await recordOld("marker-in-query.png");
  await db
    .update(productVariant)
    .set({
      thumbnail: `https://shop.example.com/search?next=${orphan.url}`,
    })
    .where(eq(productVariant.id, variantId));

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 1, deleted: 1, kept: 0 });
  expect(bucket.delete).toHaveBeenCalledWith(orphan.r2Key);
  for (const row of [absoluteQuery, relativeFragment, relativeQuery]) {
    expect(bucket.delete).not.toHaveBeenCalledWith(row.r2Key);
    const [kept] = await db
      .select()
      .from(uploadObject)
      .where(eq(uploadObject.id, row.id));
    expect(kept?.deletedAt).toBeNull();
  }
});

test("keeps an old upload referenced by a product thumbnail", async () => {
  const row = await recordOld("thumbnail.png");
  await db
    .update(product)
    .set({ thumbnail: row.url })
    .where(eq(product.id, productId));

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
  expect(bucket.delete).not.toHaveBeenCalled();

  const kept = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, row.id));
  expect(kept[0]?.deletedAt).toBeNull();
});

test("keeps an old upload referenced by a variant thumbnail", async () => {
  const row = await recordOld("variant-thumbnail.png");
  await db
    .update(productVariant)
    .set({ thumbnail: row.url })
    .where(eq(productVariant.id, variantId));

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
  expect(bucket.delete).not.toHaveBeenCalled();

  const kept = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, row.id));
  expect(kept[0]?.deletedAt).toBeNull();
});

test("keeps an old upload referenced by an inventory item thumbnail", async () => {
  const row = await recordOld("inventory-thumbnail.png");
  await db.insert(inventoryItem).values({
    id: "inv_upload_cleanup",
    storeId,
    thumbnail: row.url,
  } as never);

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
  expect(bucket.delete).not.toHaveBeenCalled();

  const kept = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, row.id));
  expect(kept[0]?.deletedAt).toBeNull();
});

test("keeps a referenced old upload whose stored url is empty", async () => {
  // Rows written around the 0041 url backfill can have url = ''; the sweep
  // must derive the serving URL from the key in both the query and the guard.
  const row = await recordOld("legacy.png");
  await db
    .update(uploadObject)
    .set({ url: "" })
    .where(eq(uploadObject.id, row.id));
  await db.insert(productImage).values({
    id: "img_legacy_empty_url",
    storeId,
    productId,
    url: row.url,
  });

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
  expect(bucket.delete).not.toHaveBeenCalled();

  const kept = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, row.id));
  expect(kept[0]?.deletedAt).toBeNull();
});

test("a store-scoped cleanup leaves another store's orphan alone", async () => {
  await db.insert(store).values({
    id: "str_cleanup_other",
    name: "Other store",
    handle: "cleanup-other-store",
  } as never);
  const other = await recordUploadedObject(db, {
    storeId: "str_cleanup_other",
    r2Key: "stores/str_cleanup_other/other.png",
    contentType: "image/png",
    size: 1,
    sha256: "other",
  });
  await db
    .update(uploadObject)
    .set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
    .where(eq(uploadObject.id, other.id));
  const own = await recordOld("own.png");

  const bucket = fakeBucket();
  const scoped = await cleanupOrphanUploads(db, bucket, new Date(), 50, storeId);
  expect(scoped).toEqual({ scanned: 1, deleted: 1, kept: 0 });
  expect(bucket.delete).toHaveBeenCalledWith(own.r2Key);
  expect(bucket.delete).not.toHaveBeenCalledWith(other.r2Key);

  const otherRow = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, other.id));
  expect(otherRow[0]?.deletedAt).toBeNull();

  // The cron path omits the filter and still drains every store.
  const global = await cleanupOrphanUploads(db, fakeBucket(), new Date(), 50);
  expect(global).toEqual({ scanned: 1, deleted: 1, kept: 0 });
  const sweptOther = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, other.id));
  expect(sweptOther[0]?.deletedAt).toBeInstanceOf(Date);
});

test("excludes old objects that a product image still references", async () => {
  const row = await recordOld("referenced.png");
  await db.insert(productImage).values({
    id: "img_upload_cleanup",
    storeId,
    productId,
    url: row.url,
  });

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
  expect(bucket.delete).not.toHaveBeenCalled();

  const kept = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, row.id));
  expect(kept[0]?.deletedAt).toBeNull();
});

test("51 old referenced uploads do not starve a newer orphan", async () => {
  // Referenced rows are older than the orphan, so an unfiltered 50-row
  // candidate query would select only references every tick.
  const referencedBase = Date.now() - 30 * 3600_000;
  for (let index = 0; index < 51; index += 1) {
    const row = await recordUpload(
      `referenced-${index}.png`,
      new Date(referencedBase + index)
    );
    await db.insert(productImage).values({
      id: `img_starve_${index}`,
      storeId,
      productId,
      url: row.url,
    });
  }
  const orphan = await recordOld("orphan.png");

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 1, deleted: 1, kept: 0 });
  expect(bucket.delete).toHaveBeenCalledWith(orphan.r2Key);

  const orphanRow = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.id, orphan.id));
  expect(orphanRow[0]?.deletedAt).toBeInstanceOf(Date);
});

test("caps each run at UPLOAD_CLEANUP_BATCH and drains the rest next run", async () => {
  for (let index = 0; index < UPLOAD_CLEANUP_BATCH + 10; index += 1) {
    await recordOld(`cap-${index}.png`);
  }

  const bucket = fakeBucket();
  const first = await cleanupOrphanUploads(db, bucket, new Date());
  expect(first).toEqual({
    scanned: UPLOAD_CLEANUP_BATCH,
    deleted: UPLOAD_CLEANUP_BATCH,
    kept: 0,
  });
  expect(bucket.delete).toHaveBeenCalledTimes(UPLOAD_CLEANUP_BATCH);

  const second = await cleanupOrphanUploads(db, bucket, new Date());
  expect(second).toEqual({ scanned: 10, deleted: 10, kept: 0 });
});

test("an R2 delete failure leaves the row undeleted for the next run", async () => {
  const row = await recordOld("fails.png");
  const errorSpy = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);

  try {
    const bucket = fakeBucket(async () => {
      throw new Error("R2 unavailable");
    });
    const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
    expect(result).toEqual({ scanned: 1, deleted: 0, kept: 1 });

    const failed = await db
      .select()
      .from(uploadObject)
      .where(eq(uploadObject.id, row.id));
    expect(failed[0]?.deletedAt).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain(row.r2Key);
  } finally {
    errorSpy.mockRestore();
  }
});

test("already deleted objects are not scanned again", async () => {
  const row = await recordOld("done.png");
  await db
    .update(uploadObject)
    .set({ deletedAt: new Date() })
    .where(eq(uploadObject.id, row.id));

  const bucket = fakeBucket();
  const result = await cleanupOrphanUploads(db, bucket, new Date(), 50);
  expect(result).toEqual({ scanned: 0, deleted: 0, kept: 0 });
});

test("POST /api/uploads/cleanup runs the same cleanup for the store", async () => {
  const old = await recordOld("http-old.png");
  const fresh = await recordUpload("http-fresh.png");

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
  expect((byKey.get(old.r2Key) as any)?.deletedAt).toBeInstanceOf(Date);
  expect((byKey.get(fresh.r2Key) as any)?.deletedAt).toBeNull();
});
