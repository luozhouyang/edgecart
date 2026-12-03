import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  like,
  isNull,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  inChunks,
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  getIso3166Country,
  mergeMetadata,
  optionalBoolean,
  optionalMetadata,
  optionalString,
  optionalStringArray,
  requiredString,
  toRegionDTO,
  region,
  regionCountry,
  assertCurrencyExists,
} from "@edgecart/commerce-core";
import type {
  ListParams,
  Iso3166Country,
  Metadata,
  CommerceDatabase,
  RegionCountryRow,
  RegionDTO,
} from "@edgecart/commerce-core";
import { assertRequestObject } from "./_request";

export interface RegionListResult {
  regions: RegionDTO[];
  count: number;
}

export interface CreateRegionInput {
  name: string;
  currency_code: string;
  automatic_taxes: boolean;
  countries: string[];
  metadata?: Metadata;
}

export interface UpdateRegionInput {
  name?: string;
  currency_code?: string;
  automatic_taxes?: boolean;
  countries?: string[];
  metadata?: Metadata;
}

/** Raw region create payload; untrusted, so every field is optional. */
export interface CreateRegionRequest {
  name?: string;
  currency_code?: string;
  automatic_taxes?: boolean;
  countries?: string[];
  metadata?: Metadata;
}

/** Raw region update payload; untrusted, so every field is optional. */
export interface UpdateRegionRequest {
  name?: string;
  currency_code?: string;
  automatic_taxes?: boolean;
  countries?: string[];
  metadata?: Metadata;
}

export async function listRegionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<RegionListResult> {
  const conditions: SQL[] = [
    eq(region.storeId, storeId),
    isNull(region.deletedAt),
  ];

  if (params.q) {
    conditions.push(like(region.name, `%${params.q}%`));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(region)
    .where(where);

  const orderColumn =
    params.order?.field === "name" ? region.name : region.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(region)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const countries = await loadCountries(
    db,
    rows.map((row) => row.id)
  );

  return {
    regions: rows.map((row) =>
      toRegionDTO(row, countries.get(row.id) ?? [])
    ),
    count: Number(value),
  };
}

export async function getRegionById(
  db: CommerceDatabase,
  storeId: string,
  regionId: string
): Promise<RegionDTO> {
  const [row] = await db
    .select()
    .from(region)
    .where(
      and(
        eq(region.id, regionId),
        eq(region.storeId, storeId),
        isNull(region.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Region not found");
  }

  const countries = await loadCountries(db, [regionId]);
  return toRegionDTO(row, countries.get(regionId) ?? []);
}

export async function createRegionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateRegionRequest
): Promise<RegionDTO> {
  const input = parseCreateRegionInput(body);
  const currencyCode = await assertCurrencyExists(db, input.currency_code);
  const countries = resolveCountries(normalizeCountries(input.countries));

  const regionId = newId(ID_PREFIX.region);

  try {
    // D1 does not support interactive transactions. batch() is atomic.
    const statements: BatchItem<"sqlite">[] = [
      db.insert(region).values({
        id: regionId,
        storeId,
        name: input.name,
        currencyCode,
        automaticTaxes: input.automatic_taxes,
        metadata: input.metadata ?? null,
      }),
      ...countries.map((country) =>
        db.insert(regionCountry).values({
          id: newId(ID_PREFIX.regionCountry),
          storeId,
          regionId,
          iso2: country.iso2,
          iso3: country.iso3,
          numCode: country.numCode,
          name: country.name,
          displayName: country.name,
          metadata: null,
        })
      ),
    ];

    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }

    return await getRegionById(db, storeId, regionId);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A country in this region is already assigned to another region"
      );
    }
    throw error;
  }
}

export async function updateRegionForStore(
  db: CommerceDatabase,
  storeId: string,
  regionId: string,
  body: UpdateRegionRequest
): Promise<RegionDTO> {
  const input = parseUpdateRegionInput(body);
  const current = await getRegionById(db, storeId, regionId);

  const currencyCode =
    input.currency_code !== undefined
      ? await assertCurrencyExists(db, input.currency_code)
      : undefined;

  const patch: Partial<typeof region.$inferInsert> = {};

  if (input.name !== undefined) patch.name = input.name;
  if (currencyCode !== undefined) patch.currencyCode = currencyCode;
  if (input.automatic_taxes !== undefined) {
    patch.automaticTaxes = input.automatic_taxes;
  }
  if (input.metadata !== undefined) {
    patch.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const countries =
    input.countries !== undefined
      ? resolveCountries(normalizeCountries(input.countries))
      : undefined;

  const statements: BatchItem<"sqlite">[] = [];

  if (Object.keys(patch).length > 0) {
    patch.updatedAt = new Date();
    statements.push(
      db
        .update(region)
        .set(patch)
        .where(
          and(
            eq(region.id, regionId),
            eq(region.storeId, storeId),
            isNull(region.deletedAt)
          )
        )
    );
  }

  if (countries !== undefined) {
    statements.push(
      db
        .update(regionCountry)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(regionCountry.regionId, regionId),
            isNull(regionCountry.deletedAt)
          )
        )
    );

    for (const country of countries) {
      statements.push(
        db.insert(regionCountry).values({
          id: newId(ID_PREFIX.regionCountry),
          storeId,
          regionId,
          iso2: country.iso2,
          iso3: country.iso3,
          numCode: country.numCode,
          name: country.name,
          displayName: country.name,
          metadata: null,
        })
      );
    }
  }

  try {
    if (statements.length > 0) {
      // D1 does not support interactive transactions. batch() is atomic.
      const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A country in this region is already assigned to another region"
      );
    }
    throw error;
  }

  return getRegionById(db, storeId, regionId);
}

export async function deleteRegionForStore(
  db: CommerceDatabase,
  storeId: string,
  regionId: string
): Promise<string> {
  // Ensure the region exists in this store before issuing the atomic batch.
  await getRegionById(db, storeId, regionId);

  await db.batch([
    db
      .update(region)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(region.id, regionId),
          eq(region.storeId, storeId),
          isNull(region.deletedAt)
        )
      ),
    db
      .update(regionCountry)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(regionCountry.regionId, regionId),
          isNull(regionCountry.deletedAt)
        )
      ),
  ]);

  return regionId;
}

export function parseCreateRegionInput(input: CreateRegionRequest): CreateRegionInput {
  assertRequestObject(input);
  const name = requiredString(input, "name", { maxLength: 120 });
  const currencyCode = requiredString(input, "currency_code", {
    maxLength: 3,
  }).toLowerCase();
  const automaticTaxes = optionalBoolean(input, "automatic_taxes") ?? true;
  const countries = optionalStringArray(input, "countries") ?? [];
  const metadata = optionalMetadata(input, "metadata");

  return {
    name,
    currency_code: currencyCode,
    automatic_taxes: automaticTaxes,
    countries,
    ...(metadata ? { metadata } : {}),
  };
}

export function parseUpdateRegionInput(input: UpdateRegionRequest): UpdateRegionInput {
  assertRequestObject(input);
  const name = optionalString(input, "name", { maxLength: 120 });
  if (name !== undefined && name === "") {
    throw new CommerceError("invalid_data", "name must be a non-empty string");
  }

  const currencyCode = optionalString(input, "currency_code", {
    maxLength: 3,
  });
  const automaticTaxes = optionalBoolean(input, "automatic_taxes");
  const countries = optionalStringArray(input, "countries");
  const metadata = optionalMetadata(input, "metadata");

  return {
    ...(name !== undefined ? { name } : {}),
    ...(currencyCode !== undefined
      ? { currency_code: currencyCode.toLowerCase() }
      : {}),
    ...(automaticTaxes !== undefined
      ? { automatic_taxes: automaticTaxes }
      : {}),
    ...(countries !== undefined ? { countries } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function normalizeCountries(countries: string[]): string[] {
  const normalized = new Set<string>();
  for (const country of countries) {
    // Medusa stores region country codes lowercase; the dictionary lookup
    // normalizes back to uppercase.
    const iso2 = country.trim().toLowerCase();
    if (!/^[a-z]{2}$/.test(iso2)) {
      throw new CommerceError(
        "invalid_data",
        `Invalid country code: ${country}. Expected ISO 3166-1 alpha-2`
      );
    }
    normalized.add(iso2);
  }
  return [...normalized];
}

function resolveCountries(countries: string[]): Iso3166Country[] {
  return countries.map((iso2) => {
    const country = getIso3166Country(iso2);
    if (!country) {
      throw new CommerceError(
        "invalid_data",
        `Unknown country code: ${iso2.toUpperCase()}`
      );
    }
    return { ...country, iso2 };
  });
}

async function loadCountries(
  db: CommerceDatabase,
  regionIds: string[]
): Promise<Map<string, RegionCountryRow[]>> {
  const countries = new Map<string, RegionCountryRow[]>();
  if (!regionIds.length) {
    return countries;
  }

  const rows = await inChunks(regionIds, (part) =>
    db
      .select()
      .from(regionCountry)
      .where(
        and(
          inArray(regionCountry.regionId, part),
          isNull(regionCountry.deletedAt)
        )
      )
  );

  for (const row of rows) {
    const list = countries.get(row.regionId) ?? [];
    list.push(row);
    countries.set(row.regionId, list);
  }

  return countries;
}
