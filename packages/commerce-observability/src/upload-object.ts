import { and, asc, desc, eq, isNull, lt, notExists } from "drizzle-orm";
import {
  appliedRowCount,
  CommerceError,
  ID_PREFIX,
  newId,
  productImage,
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
 * Deletes R2 objects that were uploaded more than 24 hours ago and are not
 * referenced by a live `product_image.url`, at most `limit` per run.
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
  limit = UPLOAD_CLEANUP_BATCH
): Promise<CleanupOrphanUploadsResult> {
  const bounded = Math.min(Math.max(limit, 1), UPLOAD_CLEANUP_BATCH);
  const cutoff = new Date(now.getTime() - UPLOAD_ORPHAN_MAX_AGE_MS);

  const candidates = await db
    .select()
    .from(uploadObject)
    .where(
      and(
        isNull(uploadObject.deletedAt),
        lt(uploadObject.createdAt, cutoff),
        notExists(
          db
            .select({ id: productImage.id })
            .from(productImage)
            .where(
              and(
                eq(productImage.storeId, uploadObject.storeId),
                eq(productImage.url, uploadObject.url),
                isNull(productImage.deletedAt)
              )
            )
        )
      )
    )
    .orderBy(asc(uploadObject.createdAt), asc(uploadObject.id))
    .limit(bounded);

  let deleted = 0;
  for (const candidate of candidates) {
    // Second guard: a product image may have been attached after the
    // candidate query ran.
    const [reference] = await db
      .select({ id: productImage.id })
      .from(productImage)
      .where(
        and(
          eq(productImage.storeId, candidate.storeId),
          eq(productImage.url, candidate.url),
          isNull(productImage.deletedAt)
        )
      )
      .limit(1);
    if (reference) {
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
    deleted += appliedRowCount(result);
  }

  return {
    scanned: candidates.length,
    deleted,
    kept: candidates.length - deleted,
  };
}
