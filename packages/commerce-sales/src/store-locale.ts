import {
  and,
  asc,
  count,
  desc,
  eq,
  sql,
} from "drizzle-orm";
import {
  CommerceError,
  ID_PREFIX,
  isUniqueViolation,
  newId,
  normalizeLocaleCode,
  outboxEvent,
  storeLocale,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  StoreLocaleRow,
} from "@edgecart/commerce-core";
import type { StoreLocaleDTO } from "@edgecart/contract";

function toStoreLocaleDTO(row: StoreLocaleRow): StoreLocaleDTO {
  return {
    id: row.id,
    localeCode: row.localeCode,
    isDefault: row.isDefault,
  };
}

function localeEventStatement(
  db: CommerceDatabase,
  input: {
    storeId: string;
    localeId: string;
    localeCode: string;
    isDefault: boolean;
    eventType: "store_locale.deleted" | "store_locale.default_changed";
  }
) {
  const now = Date.now();
  const isDefaultJson = input.isDefault
    ? sql`json('true')`
    : sql`json('false')`;
  // Drizzle renders the INSERT column list from `outboxEvent` and rejects a
  // select whose keys differ, so adding a schema column fails loudly instead
  // of silently shifting values. Gated on the preceding mutation in the same
  // D1 batch: a lost check-then-write race inserts no event row.
  return db.insert(outboxEvent).select(
    db
      .select({
        id: sql`${newId(ID_PREFIX.outboxEvent)}`.as("id"),
        storeId: sql`${input.storeId}`.as("storeId"),
        eventType: sql`${input.eventType}`.as("eventType"),
        aggregateType: sql`${"store_locale"}`.as("aggregateType"),
        aggregateId: sql`${input.localeId}`.as("aggregateId"),
        payload: sql`json_object(
          'store_id', ${input.storeId},
          'id', ${input.localeId},
          'locale_code', ${input.localeCode},
          'is_default', ${isDefaultJson}
        )`.as("payload"),
        status: sql`'pending'`.as("status"),
        attempts: sql`0`.as("attempts"),
        availableAt: sql`${now}`.as("availableAt"),
        processedAt: sql`NULL`.as("processedAt"),
        error: sql`NULL`.as("error"),
        metadata: sql`NULL`.as("metadata"),
        createdAt: sql`${now}`.as("createdAt"),
        updatedAt: sql`${now}`.as("updatedAt"),
      })
      .from(sql`(select 1)`)
      .where(sql`changes() = 1`)
  );
}

export async function listStoreLocalesForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<StoreLocaleDTO[]> {
  const rows = await db
    .select()
    .from(storeLocale)
    .where(eq(storeLocale.storeId, storeId))
    .orderBy(
      desc(storeLocale.isDefault),
      asc(storeLocale.createdAt),
      asc(storeLocale.localeCode)
    );

  return rows.map(toStoreLocaleDTO);
}

export async function getStoreLocaleForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<StoreLocaleDTO> {
  const [row] = await db
    .select()
    .from(storeLocale)
    .where(
      and(eq(storeLocale.storeId, storeId), eq(storeLocale.id, id))
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Store locale not found");
  }

  return toStoreLocaleDTO(row);
}

export async function createStoreLocaleForStore(
  db: CommerceDatabase,
  storeId: string,
  localeCode: string
): Promise<StoreLocaleDTO> {
  const normalized = normalizeLocaleCode(localeCode);
  if (!normalized) {
    throw new CommerceError("invalid_data", "Invalid locale code");
  }

  // The unique index is case-sensitive. Legacy rows may still hold a
  // non-canonical code (for example `fr-fr`), so compare case-insensitively
  // and reject a new canonical `fr-FR` instead of creating a semantic
  // duplicate. Collapsing duplicates that already exist would need a data
  // backfill; this change intentionally adds no migration.
  const [existing] = await db
    .select({ id: storeLocale.id })
    .from(storeLocale)
    .where(
      and(
        eq(storeLocale.storeId, storeId),
        eq(sql`lower(${storeLocale.localeCode})`, normalized.toLowerCase())
      )
    )
    .limit(1);

  if (existing) {
    throw new CommerceError("conflict", "Locale already exists");
  }

  const [{ value }] = await db
    .select({ value: count() })
    .from(storeLocale)
    .where(eq(storeLocale.storeId, storeId));

  const id = newId(ID_PREFIX.storeLocale);
  const isDefault = Number(value) === 0;
  try {
    await db.batch([
      db.insert(storeLocale).values({
        id,
        storeId,
        localeCode: normalized,
        isDefault,
      }),
      db.insert(outboxEvent).values({
        id: newId(ID_PREFIX.outboxEvent),
        storeId,
        eventType: "store_locale.created",
        aggregateType: "store_locale",
        aggregateId: id,
        availableAt: new Date(),
        createdAt: new Date(),
        payload: {
          store_id: storeId,
          id,
          locale_code: normalized,
          is_default: isDefault,
        },
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError("conflict", "Locale already exists");
    }
    throw error;
  }

  return await getStoreLocaleForStore(db, storeId, id);
}

export async function setDefaultStoreLocaleForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<StoreLocaleDTO> {
  const row = await getStoreLocaleForStore(db, storeId, id);
  if (row.isDefault) {
    return row;
  }

  try {
    await db.batch([
      db
        .update(storeLocale)
        .set({ isDefault: false })
        .where(
          and(
            eq(storeLocale.storeId, storeId),
            eq(storeLocale.isDefault, true)
          )
        ),
      db
        .update(storeLocale)
        .set({ isDefault: true })
        .where(
          and(eq(storeLocale.storeId, storeId), eq(storeLocale.id, id))
        ),
      localeEventStatement(db, {
        storeId,
        localeId: id,
        localeCode: row.localeCode,
        isDefault: true,
        eventType: "store_locale.default_changed",
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "Another locale became the default; refresh and retry"
      );
    }
    throw error;
  }

  return await getStoreLocaleForStore(db, storeId, id);
}

export async function deleteStoreLocaleForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<string> {
  const row = await getStoreLocaleForStore(db, storeId, id);

  if (row.isDefault) {
    throw new CommerceError("conflict", "Set another default locale first");
  }

  // Re-check `is_default` in the DELETE itself: another request may have
  // promoted this locale between the read above and the delete. The event is
  // gated on the DELETE's `changes()` in the same batch.
  const [removed] = await db.batch([
    db
      .delete(storeLocale)
      .where(
        and(
          eq(storeLocale.storeId, storeId),
          eq(storeLocale.id, id),
          eq(storeLocale.isDefault, false)
        )
      )
      .returning({ id: storeLocale.id }),
    localeEventStatement(db, {
      storeId,
      localeId: id,
      localeCode: row.localeCode,
      isDefault: false,
      eventType: "store_locale.deleted",
    }),
  ]);

  if (removed.length !== 1) {
    throw new CommerceError("conflict", "Set another default locale first");
  }

  return id;
}
