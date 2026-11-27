import {
  newId,
  ID_PREFIX,
  fulfillmentSet,
  toFulfillmentSetDTO,
  serviceZone,
  toServiceZoneDTO,
  shippingProfile,
  toShippingProfileDTO,
  shippingOptionType,
  toShippingOptionTypeDTO,
  expectObject,
  optionalMetadata,
  requiredString,
  optionalString,
  CommerceError,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  FulfillmentSetDTO,
  ServiceZoneDTO,
  ShippingProfileDTO,
  ShippingOptionTypeDTO,
} from "@edgecart/commerce-core";
import { and, eq, isNull, asc } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  throwTranslateUnique,
  getFulfillmentSetRow,
  getServiceZoneRow,
  getShippingProfileRow,
  getShippingOptionTypeRow,
} from "./_shared";

// ---------------------------------------------------------------------------
// fulfillment sets / service zones / profiles / option types
// ---------------------------------------------------------------------------

export async function createFulfillmentSetForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<FulfillmentSetDTO> {
  const input = parseFulfillmentSetInput(body);
  const id = newId(ID_PREFIX.fulfillmentSet);

  try {
    await db.insert(fulfillmentSet).values({
      id,
      storeId,
      name: input.name,
      type: input.type,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Fulfillment set already exists");
  }

  const row = await getFulfillmentSetRow(db, storeId, id);
  return toFulfillmentSetDTO(row);
}

export async function listFulfillmentSetsForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<FulfillmentSetDTO[]> {
  const rows = await db
    .select()
    .from(fulfillmentSet)
    .where(
      and(eq(fulfillmentSet.storeId, storeId), isNull(fulfillmentSet.deletedAt))
    )
    .orderBy(asc(fulfillmentSet.createdAt));

  return rows.map(toFulfillmentSetDTO);
}

export async function getFulfillmentSetForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<FulfillmentSetDTO> {
  return toFulfillmentSetDTO(await getFulfillmentSetRow(db, storeId, id));
}

export async function createServiceZoneForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<ServiceZoneDTO> {
  const input = parseServiceZoneInput(body);
  await getFulfillmentSetRow(db, storeId, input.fulfillmentSetId);
  const id = newId(ID_PREFIX.serviceZone);

  try {
    await db.insert(serviceZone).values({
      id,
      storeId,
      name: input.name,
      fulfillmentSetId: input.fulfillmentSetId,
      geoZones: input.geoZones ?? [],
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Service zone already exists");
  }

  return toServiceZoneDTO(await getServiceZoneRow(db, storeId, id));
}

export async function listServiceZonesForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: { fulfillmentSetId?: string } = {}
): Promise<ServiceZoneDTO[]> {
  const conditions: SQL[] = [
    eq(serviceZone.storeId, storeId),
    isNull(serviceZone.deletedAt),
  ];
  if (filters.fulfillmentSetId) {
    conditions.push(eq(serviceZone.fulfillmentSetId, filters.fulfillmentSetId));
  }

  const rows = await db
    .select()
    .from(serviceZone)
    .where(and(...conditions))
    .orderBy(asc(serviceZone.createdAt));

  return rows.map(toServiceZoneDTO);
}

export async function getServiceZoneForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<ServiceZoneDTO> {
  return toServiceZoneDTO(await getServiceZoneRow(db, storeId, id));
}

export async function createShippingProfileForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<ShippingProfileDTO> {
  const input = parseShippingProfileInput(body);
  const id = newId(ID_PREFIX.shippingProfile);

  try {
    await db.insert(shippingProfile).values({
      id,
      storeId,
      name: input.name,
      type: input.type,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Shipping profile already exists");
  }

  return toShippingProfileDTO(await getShippingProfileRow(db, storeId, id));
}

export async function listShippingProfilesForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<ShippingProfileDTO[]> {
  const rows = await db
    .select()
    .from(shippingProfile)
    .where(
      and(
        eq(shippingProfile.storeId, storeId),
        isNull(shippingProfile.deletedAt)
      )
    )
    .orderBy(asc(shippingProfile.createdAt));

  return rows.map(toShippingProfileDTO);
}

export async function getShippingProfileForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<ShippingProfileDTO> {
  return toShippingProfileDTO(await getShippingProfileRow(db, storeId, id));
}

export async function createShippingOptionTypeForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<ShippingOptionTypeDTO> {
  const input = parseShippingOptionTypeInput(body);
  const id = newId(ID_PREFIX.shippingOptionType);

  try {
    await db.insert(shippingOptionType).values({
      id,
      storeId,
      label: input.label,
      description: input.description ?? null,
      code: input.code,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Shipping option type already exists");
  }

  return toShippingOptionTypeDTO(
    await getShippingOptionTypeRow(db, storeId, id)
  );
}

export async function listShippingOptionTypesForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<ShippingOptionTypeDTO[]> {
  const rows = await db
    .select()
    .from(shippingOptionType)
    .where(
      and(
        eq(shippingOptionType.storeId, storeId),
        isNull(shippingOptionType.deletedAt)
      )
    )
    .orderBy(asc(shippingOptionType.createdAt));

  return rows.map(toShippingOptionTypeDTO);
}

// ---------------------------------------------------------------------------
// input parsing
// ---------------------------------------------------------------------------

function parseFulfillmentSetInput(input: unknown): {
  name: string;
  type: string;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const metadata = optionalMetadata(body);
  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    type: optionalString(body, "type", { maxLength: 60 }) ?? "shipping",
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseServiceZoneInput(input: unknown): {
  name: string;
  fulfillmentSetId: string;
  geoZones?: Record<string, unknown>[];
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const geoZones = body.geo_zones;
  if (
    geoZones !== undefined &&
    (!Array.isArray(geoZones) ||
      geoZones.some((zone) => typeof zone !== "object" || zone === null))
  ) {
    throw new CommerceError(
      "invalid_data",
      "geo_zones must be an array of objects"
    );
  }
  const metadata = optionalMetadata(body);

  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    fulfillmentSetId: requiredString(body, "fulfillment_set_id", {
      maxLength: 64,
    }),
    ...(geoZones !== undefined
      ? { geoZones: geoZones as Record<string, unknown>[] }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseShippingProfileInput(input: unknown): {
  name: string;
  type: string;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const metadata = optionalMetadata(body);
  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    type: optionalString(body, "type", { maxLength: 60 }) ?? "default",
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseShippingOptionTypeInput(input: unknown): {
  label: string;
  code: string;
  description?: string;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const description = optionalString(body, "description", { maxLength: 500 });
  const metadata = optionalMetadata(body);
  return {
    label: requiredString(body, "label", { maxLength: 120 }),
    code: requiredString(body, "code", { maxLength: 60 }),
    ...(description !== undefined ? { description } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}
