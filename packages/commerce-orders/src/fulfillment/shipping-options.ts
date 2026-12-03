import { getCartForStore } from "@edgecart/commerce-cart";
import {
  CommerceError,
  newId,
  ID_PREFIX,
  shippingOption,
  shippingOptionPrice,
  inChunks,
  serviceZone,
  toShippingOptionDTO,
  requiredString,
  optionalString,
  optionalEnum,
  optionalMetadata,
  optionalNumber,
} from "@edgecart/commerce-core";
import type {
  ShippingOptionDTO,
  CommerceDatabase,
  GeoZone,
  ListParams,
  Metadata,
  ShippingOptionData,
  ShippingOptionPriceRow,
  CalculatedShippingPriceDTO,
} from "@edgecart/commerce-core";
import { eq, isNull, and, count, asc, desc, inArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  throwTranslateUnique,
  getServiceZoneRow,
  getShippingProfileRow,
  getShippingOptionTypeRow,
} from "./_shared";

export interface ShippingOptionListResult {
  shippingOptions: ShippingOptionDTO[];
  count: number;
}

export interface ShippingOptionFilters {
  serviceZoneId?: string;
  shippingProfileId?: string;
  providerId?: string;
}

/** One `prices[]` entry as accepted by the shipping option API. */
export interface ShippingOptionPriceRequest {
  currency_code?: string;
  region_id?: string;
  amount?: number;
}

/** Raw body read by the shipping option create/update endpoints. */
export interface ShippingOptionRequest {
  name?: string;
  price_type?: "flat" | "calculated";
  data?: ShippingOptionData;
  service_zone_id?: string;
  shipping_profile_id?: string;
  provider_id?: string;
  shipping_option_type_id?: string;
  metadata?: Metadata;
  prices?: ShippingOptionPriceRequest[];
}

// ---------------------------------------------------------------------------
// shipping options
// ---------------------------------------------------------------------------

export async function createShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: ShippingOptionRequest
): Promise<ShippingOptionDTO> {
  const input = parseShippingOptionInput(body, true);
  if (input.name === undefined) {
    throw new CommerceError("invalid_data", "name is required");
  }
  await assertShippingOptionReferences(db, storeId, input);

  const id = newId(ID_PREFIX.shippingOption);
  const prices = input.prices ?? [];
  const statements: BatchItem<"sqlite">[] = [
    db.insert(shippingOption).values({
      id,
      storeId,
      name: input.name,
      priceType: input.priceType ?? "flat",
      data: input.data ?? null,
      serviceZoneId: input.serviceZoneId ?? null,
      shippingProfileId: input.shippingProfileId ?? null,
      providerId: input.providerId ?? null,
      shippingOptionTypeId: input.shippingOptionTypeId ?? null,
      metadata: input.metadata ?? null,
    }),
  ];

  if (prices.length > 0) {
    statements.push(
      db.insert(shippingOptionPrice).values(
        prices.map((price) => ({
          id: newId(ID_PREFIX.shippingOptionPrice),
          storeId,
          shippingOptionId: id,
          currencyCode: price.currencyCode,
          regionId: price.regionId ?? null,
          amount: price.amount,
        }))
      )
    );
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    throwTranslateUnique(error, "Shipping option or price already exists");
  }

  return await getShippingOptionForStore(db, storeId, id);
}

export async function listShippingOptionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: ShippingOptionFilters = {}
): Promise<ShippingOptionListResult> {
  const conditions: SQL[] = [
    eq(shippingOption.storeId, storeId),
    isNull(shippingOption.deletedAt),
  ];
  if (filters.serviceZoneId) {
    conditions.push(eq(shippingOption.serviceZoneId, filters.serviceZoneId));
  }
  if (filters.shippingProfileId) {
    conditions.push(
      eq(shippingOption.shippingProfileId, filters.shippingProfileId)
    );
  }
  if (filters.providerId) {
    conditions.push(eq(shippingOption.providerId, filters.providerId));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(shippingOption)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? shippingOption.updatedAt
      : shippingOption.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(shippingOption)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    shippingOptions: await loadShippingOptionDTOs(
      db,
      storeId,
      rows,
      null,
      null
    ),
    count: Number(value),
  };
}

export async function getShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<ShippingOptionDTO> {
  const row = await getShippingOptionRow(db, storeId, id);
  const [dto] = await loadShippingOptionDTOs(db, storeId, [row], null, null);
  return dto;
}

export async function updateShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  body: ShippingOptionRequest
): Promise<ShippingOptionDTO> {
  const existing = await getShippingOptionRow(db, storeId, id);
  const input = parseShippingOptionInput(body, false);
  await assertShippingOptionReferences(db, storeId, input);

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(shippingOption)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.priceType !== undefined
          ? { priceType: input.priceType }
          : {}),
        ...(input.data !== undefined ? { data: input.data } : {}),
        ...(input.serviceZoneId !== undefined
          ? { serviceZoneId: input.serviceZoneId }
          : {}),
        ...(input.shippingProfileId !== undefined
          ? { shippingProfileId: input.shippingProfileId }
          : {}),
        ...(input.providerId !== undefined
          ? { providerId: input.providerId }
          : {}),
        ...(input.shippingOptionTypeId !== undefined
          ? { shippingOptionTypeId: input.shippingOptionTypeId }
          : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      })
      .where(
        and(
          eq(shippingOption.id, existing.id),
          eq(shippingOption.storeId, storeId)
        )
      ),
  ];

  if (input.prices !== undefined) {
    statements.push(
      db
        .delete(shippingOptionPrice)
        .where(eq(shippingOptionPrice.shippingOptionId, existing.id))
    );
    if (input.prices.length > 0) {
      statements.push(
        db.insert(shippingOptionPrice).values(
          input.prices.map((price) => ({
            id: newId(ID_PREFIX.shippingOptionPrice),
            storeId,
            shippingOptionId: existing.id,
            currencyCode: price.currencyCode,
            regionId: price.regionId ?? null,
            amount: price.amount,
          }))
        )
      );
    }
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    throwTranslateUnique(error, "Shipping option price already exists");
  }

  return await getShippingOptionForStore(db, storeId, id);
}

export async function deleteShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getShippingOptionRow(db, storeId, id);
  await db
    .update(shippingOption)
    .set({ deletedAt: new Date() })
    .where(
      and(eq(shippingOption.id, id), eq(shippingOption.storeId, storeId))
    );
}

export async function listStoreShippingOptionsForStore(
  db: CommerceDatabase,
  storeId: string,
  query: {
    cartId?: string;
    countryCode?: string;
    currencyCode?: string;
    regionId?: string;
  }
): Promise<ShippingOptionDTO[]> {
  let currencyCode = query.currencyCode;
  let regionId = query.regionId;
  let countryCode = query.countryCode;

  if (query.cartId) {
    const cart = await getCartForStore(db, storeId, query.cartId);
    currencyCode = currencyCode ?? cart.currency_code;
    regionId = regionId ?? cart.region_id ?? undefined;
    countryCode =
      countryCode ?? cart.shipping_address?.country_code ?? undefined;
  }

  if (!currencyCode) {
    throw new CommerceError(
      "invalid_data",
      "cart_id or currency_code is required"
    );
  }

  const rows = await db
    .select()
    .from(shippingOption)
    .where(
      and(
        eq(shippingOption.storeId, storeId),
        isNull(shippingOption.deletedAt)
      )
    )
    .orderBy(asc(shippingOption.createdAt));

  const zoneIds = Array.from(
    new Set(
      rows
        .map((row) => row.serviceZoneId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const zones =
    zoneIds.length > 0
      ? await inChunks(zoneIds, (part) =>
          db
            .select()
            .from(serviceZone)
            .where(
              and(
                eq(serviceZone.storeId, storeId),
                inArray(serviceZone.id, part)
              )
            )
        )
      : [];
  const zoneById = new Map(zones.map((zone) => [zone.id, zone]));

  const eligible =
    countryCode === undefined
      ? rows
      : rows.filter((row) => {
          const zone = row.serviceZoneId
            ? zoneById.get(row.serviceZoneId)
            : null;
          if (!zone) {
            return true;
          }
          return zoneMatchesCountry(zone.geoZones, countryCode);
        });

  return await loadShippingOptionDTOs(
    db,
    storeId,
    eligible,
    currencyCode,
    regionId ?? null
  );
}

async function loadShippingOptionDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: (typeof shippingOption.$inferSelect)[],
  currencyCode: string | null,
  regionId: string | null
): Promise<ShippingOptionDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);
  const prices = await inChunks(ids, (part) =>
    db
      .select()
      .from(shippingOptionPrice)
      .where(
        and(
          eq(shippingOptionPrice.storeId, storeId),
          inArray(shippingOptionPrice.shippingOptionId, part)
        )
      )
  );

  const pricesByOption = new Map<string, ShippingOptionPriceRow[]>();
  for (const price of prices) {
    const list = pricesByOption.get(price.shippingOptionId) ?? [];
    list.push(price);
    pricesByOption.set(price.shippingOptionId, list);
  }

  const dtos: ShippingOptionDTO[] = [];
  for (const row of rows) {
    const optionPrices = pricesByOption.get(row.id) ?? [];
    let calculatedPrice: CalculatedShippingPriceDTO | null = null;

    if (currencyCode) {
      const price = chooseShippingOptionPrice(
        optionPrices,
        currencyCode,
        regionId
      );
      if (!price) {
        // Store API only lists options that can price the requested currency.
        continue;
      }
      calculatedPrice = {
        calculated_amount: price.amount,
        original_amount: price.amount,
        currency_code: price.currencyCode,
        region_id: price.regionId ?? null,
      };
    }

    dtos.push(toShippingOptionDTO(row, optionPrices, calculatedPrice));
  }

  return dtos;
}

function chooseShippingOptionPrice(
  prices: ShippingOptionPriceRow[],
  currencyCode: string,
  regionId: string | null
): ShippingOptionPriceRow | null {
  if (regionId) {
    const regional = prices.find(
      (price) => price.regionId === regionId && price.currencyCode === currencyCode
    );
    if (regional) {
      return regional;
    }
  }

  return (
    prices.find(
      (price) => price.regionId === null && price.currencyCode === currencyCode
    ) ?? null
  );
}

function zoneMatchesCountry(
  geoZones: GeoZone[],
  countryCode: string
): boolean {
  const normalized = countryCode.toLowerCase();
  return geoZones.some((zone) => {
    const code =
      typeof zone.country_code === "string"
        ? zone.country_code
        : typeof zone.countryCode === "string"
          ? zone.countryCode
          : null;
    return code?.toLowerCase() === normalized;
  });
}

async function getShippingOptionRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(shippingOption)
    .where(
      and(
        eq(shippingOption.id, id),
        eq(shippingOption.storeId, storeId),
        isNull(shippingOption.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Shipping option not found");
  }

  return row;
}

async function assertShippingOptionReferences(
  db: CommerceDatabase,
  storeId: string,
  input: {
    serviceZoneId?: string;
    shippingProfileId?: string;
    shippingOptionTypeId?: string;
  }
): Promise<void> {
  if (input.serviceZoneId) {
    await getServiceZoneRow(db, storeId, input.serviceZoneId);
  }
  if (input.shippingProfileId) {
    await getShippingProfileRow(db, storeId, input.shippingProfileId);
  }
  if (input.shippingOptionTypeId) {
    await getShippingOptionTypeRow(db, storeId, input.shippingOptionTypeId);
  }
}

function parseShippingOptionInput(
  input: ShippingOptionRequest,
  requireName: boolean
): {
  name?: string;
  priceType?: "flat" | "calculated";
  data?: ShippingOptionData;
  serviceZoneId?: string;
  shippingProfileId?: string;
  providerId?: string;
  shippingOptionTypeId?: string;
  metadata?: Metadata;
  prices?: { currencyCode: string; regionId?: string; amount: number }[];
} {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  const name = requireName
    ? requiredString(input, "name", { maxLength: 120 })
    : optionalString(input, "name", { maxLength: 120 });
  const priceType = optionalEnum(input, "price_type", [
    "flat",
    "calculated",
  ] as const);
  let data: ShippingOptionData | undefined;
  if (input.data !== undefined) {
    if (
      typeof input.data !== "object" ||
      input.data === null ||
      Array.isArray(input.data)
    ) {
      throw new CommerceError("invalid_data", "data must be an object");
    }
    data = input.data;
  }
  const serviceZoneId = optionalString(input, "service_zone_id", {
    maxLength: 64,
  });
  const shippingProfileId = optionalString(input, "shipping_profile_id", {
    maxLength: 64,
  });
  const providerId = optionalString(input, "provider_id", { maxLength: 64 });
  const shippingOptionTypeId = optionalString(
    input,
    "shipping_option_type_id",
    { maxLength: 64 }
  );
  const metadata = optionalMetadata(input, "metadata");

  let prices:
    | { currencyCode: string; regionId?: string; amount: number }[]
    | undefined;
  if (input.prices !== undefined) {
    if (!Array.isArray(input.prices)) {
      throw new CommerceError("invalid_data", "prices must be an array");
    }
    prices = input.prices.map((price, index) => {
      if (
        typeof price !== "object" ||
        price === null ||
        Array.isArray(price)
      ) {
        throw new CommerceError(
          "invalid_data",
          `prices[${index}] must be an object`
        );
      }
      const amount = optionalNumber(price, "amount");
      if (amount === undefined || !Number.isInteger(amount) || amount < 0) {
        throw new CommerceError(
          "invalid_data",
          `prices[${index}].amount must be a non-negative integer in minor units`
        );
      }
      const regionId = optionalString(price, "region_id", { maxLength: 64 });
      return {
        currencyCode: requiredString(price, "currency_code", { maxLength: 3 }),
        ...(regionId !== undefined ? { regionId } : {}),
        amount,
      };
    });
  }

  return {
    ...(name !== undefined ? { name } : {}),
    ...(priceType !== undefined ? { priceType } : {}),
    ...(data !== undefined ? { data } : {}),
    ...(serviceZoneId !== undefined ? { serviceZoneId } : {}),
    ...(shippingProfileId !== undefined ? { shippingProfileId } : {}),
    ...(providerId !== undefined ? { providerId } : {}),
    ...(shippingOptionTypeId !== undefined ? { shippingOptionTypeId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(prices !== undefined ? { prices } : {}),
  };
}
