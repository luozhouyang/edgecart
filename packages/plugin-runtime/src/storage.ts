import { and, count, eq, sql } from "drizzle-orm";
import { CommerceError, pluginDocument, pluginKv, type CommerceDatabase } from "@edgecart/commerce-core";
import type { PluginStorageData } from "@edgecart/contract";
import type { PluginStorageValue } from "@edgecart/plugin-sdk";

const MAX_KEY_LENGTH = 255;
const MAX_VALUE_BYTES = 64 * 1024;
const MAX_COLLECTION_LENGTH = 64;
const MAX_KV_KEYS_PER_INSTALL = 10_000;
const MAX_DOCUMENTS_PER_INSTALL = 10_000;

function validateKey(key: string): void {
  if (!key || key.length > MAX_KEY_LENGTH) {
    throw new CommerceError(
      "invalid_data",
      `Storage key must be 1-${MAX_KEY_LENGTH} characters`
    );
  }
}

function validateValue(value: PluginStorageValue): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new CommerceError("invalid_data", "Storage value must be JSON");
  }
  if (typeof serialized !== "string") {
    throw new CommerceError(
      "invalid_data",
      "Storage value must be JSON-serializable"
    );
  }
  if (new TextEncoder().encode(serialized).byteLength > MAX_VALUE_BYTES) {
    throw new CommerceError(
      "invalid_data",
      `Storage value must be at most ${MAX_VALUE_BYTES} bytes`
    );
  }
}

function validateCollection(collection: string): void {
  if (
    !collection ||
    collection.length > MAX_COLLECTION_LENGTH ||
    !/^[a-z][a-z0-9_]*$/.test(collection)
  ) {
    throw new CommerceError("invalid_data", "Invalid storage collection");
  }
}

export async function getPluginKv(
  db: CommerceDatabase,
  installId: string,
  storeId: string,
  key: string
): Promise<PluginStorageValue | null> {
  validateKey(key);
  const [row] = await db
    .select({ value: pluginKv.value })
    .from(pluginKv)
    .where(
      and(
        eq(pluginKv.installId, installId),
        eq(pluginKv.storeId, storeId),
        eq(pluginKv.key, key)
      )
    )
    .limit(1);
  return row?.value ?? null;
}

export async function putPluginKv(
  db: CommerceDatabase,
  installId: string,
  storeId: string,
  key: string,
  value: PluginStorageValue
): Promise<void> {
  validateKey(key);
  validateValue(value);
  const [existing] = await db
    .select({ key: pluginKv.key })
    .from(pluginKv)
    .where(and(eq(pluginKv.installId, installId), eq(pluginKv.key, key)))
    .limit(1);
  if (!existing) {
    const [{ value }] = await db
      .select({ value: count() })
      .from(pluginKv)
      .where(eq(pluginKv.installId, installId));
    if (Number(value) >= MAX_KV_KEYS_PER_INSTALL) {
      throw new CommerceError(
        "invalid_data",
        `Storage value count must be at most ${MAX_KV_KEYS_PER_INSTALL}`
      );
    }
  }
  await db
    .insert(pluginKv)
    .values({
      installId,
      storeId,
      key,
      value,
    })
    .onConflictDoUpdate({
      target: [pluginKv.installId, pluginKv.key],
      set: {
        value,
        revision: sql`${pluginKv.revision} + 1`,
        updatedAt: new Date(),
      },
    });
}

export async function deletePluginKv(
  db: CommerceDatabase,
  installId: string,
  storeId: string,
  key: string
): Promise<void> {
  validateKey(key);
  await db
    .delete(pluginKv)
    .where(
      and(
        eq(pluginKv.installId, installId),
        eq(pluginKv.storeId, storeId),
        eq(pluginKv.key, key)
      )
    );
}

export async function getPluginDocument(
  db: CommerceDatabase,
  installId: string,
  storeId: string,
  collection: string,
  docId: string
): Promise<PluginStorageData | null> {
  validateCollection(collection);
  const [row] = await db
    .select({ data: pluginDocument.data })
    .from(pluginDocument)
    .where(
      and(
        eq(pluginDocument.installId, installId),
        eq(pluginDocument.storeId, storeId),
        eq(pluginDocument.collection, collection),
        eq(pluginDocument.docId, docId)
      )
    )
    .limit(1);
  return row?.data ?? null;
}

export async function putPluginDocument(
  db: CommerceDatabase,
  installId: string,
  storeId: string,
  collection: string,
  docId: string,
  data: PluginStorageData
): Promise<void> {
  validateCollection(collection);
  validateKey(docId);
  validateValue(data);
  const [existing] = await db
    .select({ docId: pluginDocument.docId })
    .from(pluginDocument)
    .where(
      and(
        eq(pluginDocument.installId, installId),
        eq(pluginDocument.collection, collection),
        eq(pluginDocument.docId, docId)
      )
    )
    .limit(1);
  if (!existing) {
    const [{ value }] = await db
      .select({ value: count() })
      .from(pluginDocument)
      .where(eq(pluginDocument.installId, installId));
    if (Number(value) >= MAX_DOCUMENTS_PER_INSTALL) {
      throw new CommerceError(
        "invalid_data",
        `Document count must be at most ${MAX_DOCUMENTS_PER_INSTALL}`
      );
    }
  }
  await db
    .insert(pluginDocument)
    .values({ installId, storeId, collection, docId, data })
    .onConflictDoUpdate({
      target: [
        pluginDocument.installId,
        pluginDocument.collection,
        pluginDocument.docId,
      ],
      set: {
        data,
        revision: sql`${pluginDocument.revision} + 1`,
        updatedAt: new Date(),
      },
    });
}

export async function deletePluginDocument(
  db: CommerceDatabase,
  installId: string,
  storeId: string,
  collection: string,
  docId: string
): Promise<void> {
  validateCollection(collection);
  await db
    .delete(pluginDocument)
    .where(
      and(
        eq(pluginDocument.installId, installId),
        eq(pluginDocument.storeId, storeId),
        eq(pluginDocument.collection, collection),
        eq(pluginDocument.docId, docId)
      )
    );
}
