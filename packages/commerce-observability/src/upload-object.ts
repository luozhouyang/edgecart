import { and, asc, desc, eq, isNull, lt, notExists, sql } from "drizzle-orm";
import type { SQLWrapper } from "drizzle-orm";
import {
  appliedRowCount,
  CommerceError,
  ID_PREFIX,
  inventoryItem,
  newId,
  outboxEvent,
  product,
  productImage,
  productVariant,
  store,
  uploadObject,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, UploadObjectRow } from "@edgecart/commerce-core";

/** Objects younger than this may still be attached to a product being edited. */
export const UPLOAD_ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** One cleanup tick (and one manual run) deletes at most this many objects. */
export const UPLOAD_CLEANUP_BATCH = 50;
/** The storage admin page shows this many recent records. */
export const UPLOAD_OBJECT_LIST_LIMIT = 100;

export interface UploadObject {
  id: string;
  storeId: string;
  r2Key: string;
  contentType: string;
  size: number;
  sha256: string;
  /** Public serving URL, derived from the store id and the key's basename. */
  url: string;
  createdAt: Date;
  deletedAt: Date | null;
}

export interface RecordUploadedObjectInput {
  storeId: string;
  r2Key: string;
  contentType: string;
  size: number;
  sha256: string;
}

/**
 * Public URL of an uploaded object, matching the `GET /api/uploads/:storeId/:file`
 * route. Uploads are always stored as `stores/<storeId>/<file>`; using the
 * basename keeps this helper stable if that prefix changes.
 */
export function uploadObjectUrl(storeId: string, r2Key: string): string {
  const file = r2Key.split("/").pop() || r2Key;
  return `/api/uploads/${storeId}/${file}`;
}

function toUploadObject(row: UploadObjectRow): UploadObject {
  return {
    id: row.id,
    storeId: row.storeId,
    r2Key: row.r2Key,
    contentType: row.contentType,
    size: row.size,
    sha256: row.sha256,
    url: row.url,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

/**
 * Registers an object that was just written to R2. Registration is
 * bookkeeping for the orphan sweep; the upload itself already succeeded.
 */
export async function recordUploadedObject(
  db: CommerceDatabase,
  input: RecordUploadedObjectInput
): Promise<UploadObject> {
  const prefix = `stores/${input.storeId}/`;
  if (!input.r2Key.startsWith(prefix) || input.r2Key.length === prefix.length) {
    throw new CommerceError(
      "invalid_data",
      `Upload key must start with ${prefix}`
    );
  }

  const id = newId(ID_PREFIX.uploadObject);
  const createdAt = new Date();
  const url = uploadObjectUrl(input.storeId, input.r2Key);
  await db.insert(uploadObject).values({
    id,
    storeId: input.storeId,
    r2Key: input.r2Key,
    contentType: input.contentType,
    url,
    size: input.size,
    sha256: input.sha256,
    createdAt,
  });

  return {
    id,
    storeId: input.storeId,
    r2Key: input.r2Key,
    contentType: input.contentType,
    size: input.size,
    sha256: input.sha256,
    url,
    createdAt,
    deletedAt: null,
  };
}

/**
 * Recent uploads for one store, newest first. Soft-deleted rows are included
 * so the storage page can show what cleanup removed.
 */
export async function listUploadObjectsForStore(
  db: CommerceDatabase,
  storeId: string,
  limit = UPLOAD_OBJECT_LIST_LIMIT
): Promise<UploadObject[]> {
  const bounded = Math.min(Math.max(limit, 1), 200);
  const rows = await db
    .select()
    .from(uploadObject)
    .where(eq(uploadObject.storeId, storeId))
    .orderBy(desc(uploadObject.createdAt), desc(uploadObject.id))
    .limit(bounded);

  return rows.map(toUploadObject);
}

export interface CleanupOrphanUploadsResult {
  scanned: number;
  deleted: number;
  kept: number;
}

/**
 * SQL for a row's public URL. Rows written before the `url` column existed
 * have `url = ''`; the migration backfilled most of them, but deriving the
 * same value the upload route returns keeps every boundary row comparable.
 */
function uploadUrlExpression() {
  return sql<string>`case when ${uploadObject.url} <> '' then ${uploadObject.url} else '/api/uploads/' || ${uploadObject.storeId} || '/' || substr(${uploadObject.r2Key}, length('stores/' || ${uploadObject.storeId} || '/') + 1) end`;
}

/**
 * SQL twin of `uploadUrlPath`. Query and fragment are stripped first, so a
 * `/api/uploads/` marker that only appears in a query string is inert. Upload
 * URLs always contain the marker in their pathname; when it is absent both
 * twins return the query/fragment-stripped raw value (not a parsed pathname),
 * which keeps them identical for absolute URLs without scheme parsing.
 *
 * The CASE expression cannot use the plain `url` / `logo_url` indexes. A
 * future migration should add expression indexes on the normalized path (or
 * store references as paths) if these tables grow; no schema change now.
 */
function stripUrlSuffixExpression(
  expression: SQLWrapper,
  marker: "?" | "#"
) {
  // Inline the one-character markers: binding them would multiply parameters
  // across the five reference subqueries and hit D1's variable limit.
  const literal = sql.raw(marker === "?" ? "'?'" : "'#'");
  return sql<string>`case when instr(${expression}, ${literal}) > 0 then substr(${expression}, 1, instr(${expression}, ${literal}) - 1) else ${expression} end`;
}

/**
 * Compares upload references by path. A reference may be stored as an
 * absolute URL (`https://host/api/uploads/...?v=1#frag`), while upload rows
 * carry the path the app serves. Both sides are reduced to the
 * `/api/uploads/...` part when present, so query strings and fragments
 * neither hide a real reference nor protect an unrelated URL that merely
 * mentions the marker in its query.
 */
function uploadUrlPathExpression(expression: SQLWrapper) {
  const withoutQuery = stripUrlSuffixExpression(expression, "?");
  const withoutFragment = stripUrlSuffixExpression(withoutQuery, "#");
  const uploadMarker = sql.raw("'/api/uploads/'");
  return sql<string>`case when instr(${withoutFragment}, ${uploadMarker}) > 0 then substr(${withoutFragment}, instr(${withoutFragment}, ${uploadMarker})) else ${withoutFragment} end`;
}

/** JS twin of `uploadUrlPathExpression` for the per-candidate guard. */
function uploadUrlPath(value: string): string {
  let path = value;
  const query = path.indexOf("?");
  if (query >= 0) {
    path = path.slice(0, query);
  }
  const fragment = path.indexOf("#");
  if (fragment >= 0) {
    path = path.slice(0, fragment);
  }
  const marker = path.indexOf("/api/uploads/");
  return marker >= 0 ? path.slice(marker) : path;
}

/**
 * Whether a live row still points at this upload. `product_image.url`,
 * `product.thumbnail`, `product_variant.thumbnail`,
 * `inventory_item.thumbnail` and `store.logo_url` are the supported
 * references; every row must be live in the upload's own store.
 */
async function hasLiveReference(
  db: CommerceDatabase,
  candidate: UploadObjectRow
): Promise<boolean> {
  const url = uploadUrlPath(
    candidate.url || uploadObjectUrl(candidate.storeId, candidate.r2Key)
  );

  const [image] = await db
    .select({ id: productImage.id })
    .from(productImage)
    .where(
      and(
        eq(productImage.storeId, candidate.storeId),
        eq(uploadUrlPathExpression(productImage.url), url),
        isNull(productImage.deletedAt)
      )
    )
    .limit(1);
  if (image) return true;

  const [logo] = await db
    .select({ id: store.id })
    .from(store)
    .where(
      and(
        eq(store.id, candidate.storeId),
        eq(uploadUrlPathExpression(store.logoUrl), url),
        isNull(store.deletedAt)
      )
    )
    .limit(1);
  if (logo) return true;

  const [thumbnail] = await db
    .select({ id: product.id })
    .from(product)
    .where(
      and(
        eq(product.storeId, candidate.storeId),
        eq(uploadUrlPathExpression(product.thumbnail), url),
        isNull(product.deletedAt)
      )
    )
    .limit(1);
  if (thumbnail) return true;

  const [variantThumbnail] = await db
    .select({ id: productVariant.id })
    .from(productVariant)
    .where(
      and(
        eq(productVariant.storeId, candidate.storeId),
        eq(uploadUrlPathExpression(productVariant.thumbnail), url),
        isNull(productVariant.deletedAt)
      )
    )
    .limit(1);
  if (variantThumbnail) return true;

  const [inventoryThumbnail] = await db
    .select({ id: inventoryItem.id })
    .from(inventoryItem)
    .where(
      and(
        eq(inventoryItem.storeId, candidate.storeId),
        eq(uploadUrlPathExpression(inventoryItem.thumbnail), url),
        isNull(inventoryItem.deletedAt)
      )
    )
    .limit(1);

  return Boolean(inventoryThumbnail);
}

/**
 * Deletes R2 objects that were uploaded more than 24 hours ago and are not
 * referenced by a live `product_image.url`, `product.thumbnail`,
 * `product_variant.thumbnail`, `inventory_item.thumbnail` or
 * `store.logo_url`, at most `limit` per run. Pass `storeId` to restrict a
 * manual run to one store; the scheduled sweep omits it and runs globally.
 *
 * Candidate selection excludes referenced rows in SQL. Without that filter,
 * 50 old attached uploads would fill every batch and starve newer orphans
 * forever. A per-candidate reference check remains as a second guard for a
 * reference created between the query and the delete.
 *
 * Rows are selected oldest-first so a backlog drains across ticks. The R2
 * delete happens before the soft delete: if the process dies in between, the
 * next tick retries the (idempotent) R2 delete instead of leaking the object.
 * A failed delete is logged and skipped so one bad key cannot block the batch.
 */
export async function cleanupOrphanUploads(
  db: CommerceDatabase,
  bucket: R2Bucket,
  now: Date,
  limit = UPLOAD_CLEANUP_BATCH,
  storeId?: string,
  options: { dryRun?: boolean } = {}
): Promise<CleanupOrphanUploadsResult> {
  const dryRun = options.dryRun === true;
  const bounded = Math.min(Math.max(limit, 1), UPLOAD_CLEANUP_BATCH);
  const cutoff = new Date(now.getTime() - UPLOAD_ORPHAN_MAX_AGE_MS);
  const candidateUrl = uploadUrlPathExpression(uploadUrlExpression());
  const storeFilter = storeId
    ? eq(uploadObject.storeId, storeId)
    : undefined;

  const candidates = await db
    .select()
    .from(uploadObject)
    .where(
      and(
        isNull(uploadObject.deletedAt),
        lt(uploadObject.createdAt, cutoff),
        storeFilter,
        notExists(
          db
            .select({ id: productImage.id })
            .from(productImage)
            .where(
              and(
                eq(productImage.storeId, uploadObject.storeId),
                eq(uploadUrlPathExpression(productImage.url), candidateUrl),
                isNull(productImage.deletedAt)
              )
            )
        ),
        notExists(
          db
            .select({ id: store.id })
            .from(store)
            .where(
              and(
                eq(store.id, uploadObject.storeId),
                eq(uploadUrlPathExpression(store.logoUrl), candidateUrl),
                isNull(store.deletedAt)
              )
            )
        ),
        notExists(
          db
            .select({ id: product.id })
            .from(product)
            .where(
              and(
                eq(product.storeId, uploadObject.storeId),
                eq(uploadUrlPathExpression(product.thumbnail), candidateUrl),
                isNull(product.deletedAt)
              )
            )
        ),
        notExists(
          db
            .select({ id: productVariant.id })
            .from(productVariant)
            .where(
              and(
                eq(productVariant.storeId, uploadObject.storeId),
                eq(uploadUrlPathExpression(productVariant.thumbnail), candidateUrl),
                isNull(productVariant.deletedAt)
              )
            )
        ),
        notExists(
          db
            .select({ id: inventoryItem.id })
            .from(inventoryItem)
            .where(
              and(
                eq(inventoryItem.storeId, uploadObject.storeId),
                eq(uploadUrlPathExpression(inventoryItem.thumbnail), candidateUrl),
                isNull(inventoryItem.deletedAt)
              )
            )
        )
      )
    )
    .orderBy(asc(uploadObject.createdAt), asc(uploadObject.id))
    .limit(bounded);

  let deleted = 0;
  const scannedByStore = new Map<string, number>();
  const deletedByStore = new Map<string, number>();
  for (const candidate of candidates) {
    scannedByStore.set(
      candidate.storeId,
      (scannedByStore.get(candidate.storeId) ?? 0) + 1
    );
    // Second guard: a reference may have been created after the candidate
    // query ran.
    if (await hasLiveReference(db, candidate)) {
      continue;
    }
    if (dryRun) {
      // Dry-run counts eligible objects without deleting or mutating rows.
      continue;
    }

    try {
      await bucket.delete(candidate.r2Key);
    } catch (error) {
      // Leave the row undeleted so a later tick retries this key.
      console.error(
        JSON.stringify({
          event: "upload.cleanup.delete.error",
          storeId: candidate.storeId,
          key: candidate.r2Key,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      continue;
    }
    const result = await db
      .update(uploadObject)
      .set({ deletedAt: now })
      .where(
        and(
          eq(uploadObject.id, candidate.id),
          isNull(uploadObject.deletedAt)
        )
      )
      .run();
    const removed = appliedRowCount(result);
    if (removed > 0) {
      deleted += removed;
      deletedByStore.set(
        candidate.storeId,
        (deletedByStore.get(candidate.storeId) ?? 0) + removed
      );
    }
  }

  for (const [eventStoreId, scanned] of scannedByStore) {
    const deletedForStore = deletedByStore.get(eventStoreId) ?? 0;
    await db.insert(outboxEvent).values({
      id: newId(ID_PREFIX.outboxEvent),
      storeId: eventStoreId,
      eventType: "upload.cleanup_completed",
      aggregateType: "upload",
      aggregateId: eventStoreId,
      payload: {
        store_id: eventStoreId,
        scanned,
        deleted: deletedForStore,
        kept: scanned - deletedForStore,
        batch_limit: bounded,
        dry_run: dryRun,
      },
    });
  }

  const result = {
    scanned: candidates.length,
    deleted,
    kept: candidates.length - deleted,
  };
  console.info(
    JSON.stringify({
      event: "upload.cleanup_completed",
      store_id: storeId ?? null,
      scanned: result.scanned,
      deleted: result.deleted,
      kept: result.kept,
      dry_run: dryRun,
    })
  );
  return result;
}
