import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  like,
  isNull,
  ne,
  or,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { inChunks } from "../common/chunks";
import type { ListParams } from "../common/pagination";
import { CommerceError, isUniqueViolation } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import { mergeMetadata, type Metadata } from "../common/metadata";
import { slugify } from "../common/slug";
import {
  expectObject,
  optionalEnum,
  optionalMetadata,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toStoreDTO,
  type StoreCurrencyRow,
  type StoreDTO,
  type StoreLocaleRow,
} from "../dto/store";
import {
  STORE_STATUSES,
  store,
  storeCurrency,
  storeLocale,
  type StoreStatus,
} from "../schema/store";
import { storeMember, type StoreRole } from "../schema/store-member";
import { currency } from "../schema/currency";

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

export interface CreateStoreInput {
  name: string;
  handle?: string;
  domain?: string;
  description?: string;
  logo_url?: string;
  status: StoreStatus;
  timezone: string;
  currency_code: string;
  locale_code: string;
  metadata?: Metadata;
}

export interface UpdateStoreInput {
  name?: string;
  handle?: string;
  domain?: string;
  description?: string;
  logo_url?: string;
  status?: StoreStatus;
  timezone?: string;
  default_region_id?: string;
  default_sales_channel_id?: string;
  default_location_id?: string;
  metadata?: Metadata;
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
  body: unknown
): Promise<StoreDTO> {
  const input = parseCreateStoreInput(body);
  const currencyCode = await ensureCurrency(db, input.currency_code);
  const handle = await resolveUniqueHandle(db, input.name, input.handle);

  const storeId = newId(ID_PREFIX.store);

  try {
    // D1 does not support interactive transactions. batch() is atomic.
    const statements = [
      db.insert(store).values({
        id: storeId,
        name: input.name,
        handle,
        domain: input.domain ?? null,
        description: input.description ?? null,
        logoUrl: input.logo_url ?? null,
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
        id: newId(ID_PREFIX.storeLocale),
        storeId,
        localeCode: input.locale_code,
      }),
    ];

    await db.batch(statements as any);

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
  body: unknown
): Promise<StoreDTO> {
  const input = parseUpdateStoreInput(body);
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
  if (input.logo_url !== undefined) patch.logoUrl = input.logo_url || null;
  if (input.status !== undefined) patch.status = input.status;
  if (input.timezone !== undefined) patch.timezone = input.timezone;
  if (input.default_region_id !== undefined) {
    patch.defaultRegionId = input.default_region_id || null;
  }
  if (input.default_sales_channel_id !== undefined) {
    patch.defaultSalesChannelId = input.default_sales_channel_id || null;
  }
  if (input.default_location_id !== undefined) {
    patch.defaultLocationId = input.default_location_id || null;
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

export function parseCreateStoreInput(input: unknown): CreateStoreInput {
  const body = expectObject(input);
  const name = requiredString(body, "name", { maxLength: 120 });
  const rawHandle = optionalString(body, "handle", { maxLength: 80 });
  const handle = rawHandle ? normalizeHandle(rawHandle) : undefined;
  const domain = normalizeDomain(optionalString(body, "domain", { maxLength: 253 }));
  const description = optionalString(body, "description", { maxLength: 2000 });
  const logoUrl = optionalString(body, "logo_url", { maxLength: 500 });
  const status =
    optionalEnum(body, "status", STORE_STATUSES) ?? "active";
  const timezone =
    optionalString(body, "timezone", { maxLength: 64 }) ?? "UTC";
  const currencyCode =
    optionalString(body, "currency_code", { maxLength: 3 }) ?? "usd";
  const localeCode =
    optionalString(body, "locale_code", { maxLength: 35 }) ?? "en-US";
  const metadata = optionalMetadata(body);

  return {
    name,
    ...(handle ? { handle } : {}),
    ...(domain ? { domain } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(logoUrl !== undefined ? { logo_url: logoUrl } : {}),
    status,
    timezone,
    currency_code: currencyCode.toLowerCase(),
    locale_code: localeCode,
    ...(metadata ? { metadata } : {}),
  };
}

export function parseUpdateStoreInput(input: unknown): UpdateStoreInput {
  const body = expectObject(input);

  const name = optionalString(body, "name", { maxLength: 120 });
  if (name !== undefined && name === "") {
    throw new CommerceError("invalid_data", "name must be a non-empty string");
  }

  const rawHandle = optionalString(body, "handle", { maxLength: 80 });
  const handle = rawHandle ? normalizeHandle(rawHandle) : undefined;

  const domain = normalizeDomain(optionalString(body, "domain", { maxLength: 253 }));
  const description = optionalString(body, "description", { maxLength: 2000 });
  const logoUrl = optionalString(body, "logo_url", { maxLength: 500 });
  const status = optionalEnum(body, "status", STORE_STATUSES);
  const timezone = optionalString(body, "timezone", { maxLength: 64 });
  const defaultRegionId = optionalString(body, "default_region_id", {
    maxLength: 64,
  });
  const defaultSalesChannelId = optionalString(
    body,
    "default_sales_channel_id",
    { maxLength: 64 }
  );
  const defaultLocationId = optionalString(body, "default_location_id", {
    maxLength: 64,
  });
  const metadata = optionalMetadata(body);

  return {
    ...(name !== undefined ? { name } : {}),
    ...(handle !== undefined ? { handle } : {}),
    ...(domain !== undefined ? { domain } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(logoUrl !== undefined ? { logo_url: logoUrl } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    ...(defaultRegionId !== undefined
      ? { default_region_id: defaultRegionId }
      : {}),
    ...(defaultSalesChannelId !== undefined
      ? { default_sales_channel_id: defaultSalesChannelId }
      : {}),
    ...(defaultLocationId !== undefined
      ? { default_location_id: defaultLocationId }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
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

function normalizeHandle(value: string): string {
  const handle = slugify(value);
  if (!handle) {
    throw new CommerceError(
      "invalid_data",
      "handle must contain at least one letter or number"
    );
  }
  return handle;
}

function normalizeDomain(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .trim()
    .toLowerCase();
}
