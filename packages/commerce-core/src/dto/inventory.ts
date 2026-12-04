import type { InferSelectModel } from "drizzle-orm";
import type {
  InventoryItemDTO,
  InventoryLevelDTO,
  ProductVariantInventoryItemDTO,
  ReservationItemDTO,
  StockLocationAddressDTO,
  StockLocationDTO,
} from "@edgecart/contract";
import type {
  inventoryItem,
  inventoryLevel,
  reservationItem,
  stockLocation,
  stockLocationAddress,
} from "../schemas/inventory";

export type StockLocationRow = InferSelectModel<typeof stockLocation>;
export type StockLocationAddressRow = InferSelectModel<
  typeof stockLocationAddress
>;
export type InventoryItemRow = InferSelectModel<typeof inventoryItem>;
export type InventoryLevelRow = InferSelectModel<typeof inventoryLevel>;
export type ReservationItemRow = InferSelectModel<typeof reservationItem>;

export function toStockLocationAddressDTO(
  row: StockLocationAddressRow
): StockLocationAddressDTO {
  return {
    id: row.id,
    company: row.company ?? null,
    address1: row.address1 ?? null,
    address2: row.address2 ?? null,
    city: row.city ?? null,
    countryCode: row.countryCode ?? null,
    province: row.province ?? null,
    postalCode: row.postalCode ?? null,
    phone: row.phone ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toStockLocationDTO(
  row: StockLocationRow,
  address: StockLocationAddressRow | null = null
): StockLocationDTO {
  return {
    id: row.id,
    name: row.name,
    addressId: row.addressId ?? null,
    address: address ? toStockLocationAddressDTO(address) : null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toInventoryLevelDTO(row: InventoryLevelRow): InventoryLevelDTO {
  return {
    id: row.id,
    inventoryItemId: row.inventoryItemId,
    locationId: row.locationId,
    stockedQuantity: row.stockedQuantity,
    reservedQuantity: row.reservedQuantity,
    incomingQuantity: row.incomingQuantity,
    availableQuantity: row.stockedQuantity - row.reservedQuantity,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toInventoryItemDTO(
  row: InventoryItemRow,
  levels: InventoryLevelRow[] = []
): InventoryItemDTO {
  return {
    id: row.id,
    sku: row.sku ?? null,
    originCountry: row.originCountry ?? null,
    hsCode: row.hsCode ?? null,
    midCode: row.midCode ?? null,
    material: row.material ?? null,
    unitOfMeasure: row.unitOfMeasure ?? null,
    weight: row.weight ?? null,
    length: row.length ?? null,
    height: row.height ?? null,
    width: row.width ?? null,
    requiresShipping: row.requiresShipping,
    description: row.description ?? null,
    title: row.title ?? null,
    thumbnail: row.thumbnail ?? null,
    metadata: row.metadata ?? {},
    locationLevels: levels.map(toInventoryLevelDTO),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toReservationItemDTO(
  row: ReservationItemRow
): ReservationItemDTO {
  return {
    id: row.id,
    inventoryItemId: row.inventoryItemId,
    lineItemId: row.lineItemId ?? null,
    locationId: row.locationId,
    quantity: row.quantity,
    allowBackorder: row.allowBackorder,
    externalId: row.externalId ?? null,
    description: row.description ?? null,
    createdBy: row.createdBy ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
