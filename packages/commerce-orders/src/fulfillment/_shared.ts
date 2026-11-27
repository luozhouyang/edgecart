import {
  fulfillmentSet,
  CommerceError,
  serviceZone,
  shippingProfile,
  shippingOptionType,
  isUniqueViolation,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import { and, eq, isNull } from "drizzle-orm";

export async function getFulfillmentSetRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(fulfillmentSet)
    .where(
      and(
        eq(fulfillmentSet.id, id),
        eq(fulfillmentSet.storeId, storeId),
        isNull(fulfillmentSet.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Fulfillment set not found");
  }

  return row;
}

export async function getServiceZoneRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(serviceZone)
    .where(
      and(
        eq(serviceZone.id, id),
        eq(serviceZone.storeId, storeId),
        isNull(serviceZone.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Service zone not found");
  }

  return row;
}

export async function getShippingProfileRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(shippingProfile)
    .where(
      and(
        eq(shippingProfile.id, id),
        eq(shippingProfile.storeId, storeId),
        isNull(shippingProfile.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Shipping profile not found");
  }

  return row;
}

export async function getShippingOptionTypeRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(shippingOptionType)
    .where(
      and(
        eq(shippingOptionType.id, id),
        eq(shippingOptionType.storeId, storeId),
        isNull(shippingOptionType.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Shipping option type not found");
  }

  return row;
}

export function throwTranslateUnique(error: unknown, message: string): never {
  if (isUniqueViolation(error)) {
    throw new CommerceError("duplicate_error", message);
  }
  throw error;
}
