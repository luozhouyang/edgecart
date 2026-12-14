import { and, asc, count, desc, eq, inArray, like, isNull, ne, or, } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  inChunks, CommerceError, isUniqueViolation, ID_PREFIX, newId, mergeMetadata, normalizeLocaleCode, outboxEvent, slugify, toStoreDTO, store, storeCurrency, storeLocale, storeMember, currency } from "@edgecart/commerce-core";
import type { ListParams, CommerceDatabase, StoreCurrencyRow, StoreLocaleRow } from "@edgecart/commerce-core";
import type { StoreRole, StoreDTO } from "@edgecart/contract";
import type { CreateStoreInput, UpdateStoreInput } from "@edgecart/api-schemas";

const ROLE_RANK: Record<StoreRole, number> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
};

export interface StoreListResult {
  stores: StoreDTO[];
  count: number;
}

export function hasStoreRole(actual: StoreRole, required: StoreRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export async function assertStoreMembership(
  db: CommerceDatabase,
  userId: string,
  storeId: string,
  required: StoreRole = "viewer"
) {
  const [membership] = await db
    .select({ member: storeMember })
    .from(storeMember)
    .innerJoin(store, eq(store.id, storeMember.storeId))
    .where(
      and(
        eq(storeMember.storeId, storeId),
        eq(storeMember.userId, userId),
        isNull(store.deletedAt)
      )
    )
    .limit(1)
    .then((rows) => rows.map((row) => row.member));

  if (!membership || !hasStoreRole(membership.role, required)) {
    // Do not leak whether the store exists to non-members.
    throw new CommerceError("not_found", "Store not found");
  }

  return membership;
}

export async function listStoresForUser(
  db: CommerceDatabase,
  userId: string,
  params: ListParams
): Promise<StoreListResult> {
  const conditions: SQL[] = [
    eq(storeMember.userId, userId),
    isNull(store.deletedAt),
  ];

  if (params.q) {
    const pattern = `%${params.q}%`;
    const filter = or(
      like(store.name, pattern),
      like(store.handle, pattern)
    );
    if (filter) {
      conditions.push(filter);
    }
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(storeMember)
    .innerJoin(store, eq(store.id, storeMember.storeId))
    .where(where);

  const orderColumn =
    params.order?.field === "name"
      ? store.name
      : params.order?.field === "updated_at"
        ? store.updatedAt
        : store.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select({ store })
    .from(storeMember)
    .innerJoin(store, eq(store.id, storeMember.storeId))
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const storeRows = rows.map((row) => row.store);
  const relations = await loadStoreRelations(
    db,
    storeRows.map((row) => row.id)
  );

  return {
    stores: storeRows.map((row) =>
      toStoreDTO(
        row,
        relations.currencies.get(row.id) ?? [],
        relations.locales.get(row.id) ?? []
      )
    ),
    count: Number(value),
  };
}

export async function getStoreById(
  db: CommerceDatabase,
  storeId: string
): Promise<StoreDTO> {
  const [row] = await db
    .select()
    .from(store)
    .where(and(eq(store.id, storeId), isNull(store.deletedAt)))
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Store not found");
  }

  const relations = await loadStoreRelations(db, [storeId]);
  return toStoreDTO(
    row,
    relations.currencies.get(storeId) ?? [],
    relations.locales.get(storeId) ?? []
  );
}

export async function createStoreForUser(
  db: CommerceDatabase,
  userId: string,
  input: CreateStoreInput
): Promise<StoreDTO> {
  const currencyCode = await ensureCurrency(db, input.currencyCode);
  const handle = await resolveUniqueHandle(db, input.name, input.handle);
  const localeCode = normalizeLocaleCode(input.localeCode);
  if (!localeCode) {
    throw new CommerceError("invalid_data", "Invalid locale code");
  }

  const storeId = newId(ID_PREFIX.store);
  const localeId = newId(ID_PREFIX.storeLocale);

  try {
    // D1 does not support interactive transactions. batch() is atomic.
    const statements: BatchItem<"sqlite">[] = [
      db.insert(store).values({
        id: storeId,
        name: input.name,
        handle,
        domain: input.domain ?? null,
        description: input.description ?? null,
        logoUrl: input.logoUrl ?? null,
        status: input.status,
        timezone: input.timezone,
        metadata: input.metadata ?? null,
      }),
      db.insert(storeMember).values({
        id: newId(ID_PREFIX.storeMember),
        storeId,
        userId,
        role: "owner",
      }),
      db.insert(storeCurrency).values({
        id: newId(ID_PREFIX.storeCurrency),
        storeId,
        currencyCode,
        isDefault: true,
      }),
      db.insert(storeLocale).values({
        id: localeId,
        storeId,
        localeCode,
        isDefault: true,
      }),
      db.insert(outboxEvent).values({
        id: newId(ID_PREFIX.outboxEvent),
        storeId,
        eventType: "store_locale.created",
        aggregateType: "store_locale",
        aggregateId: localeId,
        payload: {
          store_id: storeId,
          id: localeId,
          locale_code: localeCode,
          is_default: true,
        },
      }),
    ];

    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }

    return await getStoreById(db, storeId);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A store with this handle or domain already exists"
      );
    }
    throw error;
  }
}

export async function updateStoreForUser(
  db: CommerceDatabase,
  storeId: string,
  input: UpdateStoreInput
): Promise<StoreDTO> {
  const current = await getStoreById(db, storeId);

  if (input.handle && input.handle !== current.handle) {
    const [existing] = await db
      .select({ id: store.id })
      .from(store)
      .where(
        and(
          eq(store.handle, input.handle),
          ne(store.id, storeId),
          isNull(store.deletedAt)
        )
      )
      .limit(1);
    if (existing) {
      throw new CommerceError(
        "duplicate_error",
        `Store handle "${input.handle}" already exists`
      );
    }
  }

  const nextDomain =
    input.domain !== undefined ? input.domain || null : undefined;

  if (nextDomain && nextDomain !== current.domain) {
    const [existing] = await db
      .select({ id: store.id })
      .from(store)
      .where(
        and(
          eq(store.domain, nextDomain),
          ne(store.id, storeId),
          isNull(store.deletedAt)
        )
      )
      .limit(1);
    if (existing) {
      throw new CommerceError(
        "duplicate_error",
        `Store domain "${nextDomain}" already exists`
      );
    }
  }

  const patch: Partial<typeof store.$inferInsert> = {};

  if (input.name !== undefined) patch.name = input.name;
  if (input.handle !== undefined) patch.handle = input.handle;
  if (input.domain !== undefined) patch.domain = nextDomain;
  if (input.description !== undefined) {
    patch.description = input.description || null;
  }
  if (input.logoUrl !== undefined) patch.logoUrl = input.logoUrl || null;
  if (input.status !== undefined) patch.status = input.status;
  if (input.timezone !== undefined) patch.timezone = input.timezone;
  if (input.defaultRegionId !== undefined) {
    patch.defaultRegionId = input.defaultRegionId || null;
  }
  if (input.defaultSalesChannelId !== undefined) {
    patch.defaultSalesChannelId = input.defaultSalesChannelId || null;
  }
  if (input.defaultLocationId !== undefined) {
    patch.defaultLocationId = input.defaultLocationId || null;
  }
  if (input.metadata !== undefined) {
    patch.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  if (Object.keys(patch).length === 0) {
    return current;
  }

  patch.updatedAt = new Date();

  const result = await db
    .update(store)
    .set(patch)
    .where(and(eq(store.id, storeId), isNull(store.deletedAt)))
    .returning({ id: store.id });

  if (!result.length) {
    throw new CommerceError("not_found", "Store not found");
  }

  return getStoreById(db, storeId);
}

export async function deleteStoreForUser(
  db: CommerceDatabase,
  storeId: string
): Promise<string> {
  const result = await db
    .update(store)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(store.id, storeId), isNull(store.deletedAt)))
    .returning({ id: store.id });

  if (!result.length) {
    throw new CommerceError("not_found", "Store not found");
  }

  return result[0].id;
}

async function loadStoreRelations(
  db: CommerceDatabase,
  storeIds: string[]
): Promise<{
  currencies: Map<string, StoreCurrencyRow[]>;
  locales: Map<string, StoreLocaleRow[]>;
}> {
  const currencies = new Map<string, StoreCurrencyRow[]>();
  const locales = new Map<string, StoreLocaleRow[]>();

  if (!storeIds.length) {
    return { currencies, locales };
  }

  const [currencyRows, localeRows] = await Promise.all([
    inChunks(storeIds, (part) =>
      db
        .select()
        .from(storeCurrency)
        .where(inArray(storeCurrency.storeId, part))
    ),
    inChunks(storeIds, (part) =>
      db
        .select()
        .from(storeLocale)
        .where(inArray(storeLocale.storeId, part))
        // The storefront uses the first locale as its default; keep the
        // explicit default first everywhere locales are assembled.
        .orderBy(
          asc(storeLocale.storeId),
          desc(storeLocale.isDefault),
          asc(storeLocale.createdAt),
          asc(storeLocale.localeCode)
        )
    ),
  ]);

  for (const row of currencyRows) {
    const list = currencies.get(row.storeId) ?? [];
    list.push(row);
    currencies.set(row.storeId, list);
  }

  for (const row of localeRows) {
    const list = locales.get(row.storeId) ?? [];
    list.push(row);
    locales.set(row.storeId, list);
  }

  return { currencies, locales };
}

async function ensureCurrency(
  db: CommerceDatabase,
  code: string
): Promise<string> {
  const normalized = code.toLowerCase();
  const [row] = await db
    .select({ code: currency.code })
    .from(currency)
    .where(eq(currency.code, normalized))
    .limit(1);

  if (!row) {
    throw new CommerceError(
      "invalid_data",
      `Unsupported currency: ${normalized}`
    );
  }

  return normalized;
}

async function resolveUniqueHandle(
  db: CommerceDatabase,
  name: string,
  requestedHandle?: string
): Promise<string> {
  const explicit = requestedHandle?.trim();
  let handle = explicit || slugify(name) || "store";

  if (explicit) {
    const [existing] = await db
      .select({ id: store.id })
      .from(store)
      .where(and(eq(store.handle, handle), isNull(store.deletedAt)))
      .limit(1);
    if (existing) {
      throw new CommerceError(
        "duplicate_error",
        `Store handle "${handle}" already exists`
      );
    }
    return handle;
  }

  const [existing] = await db
    .select({ id: store.id })
    .from(store)
    .where(and(eq(store.handle, handle), isNull(store.deletedAt)))
    .limit(1);

  if (existing) {
    handle = `${handle}-${newId("h").slice(-6).toLowerCase()}`;
  }

  return handle;
}
