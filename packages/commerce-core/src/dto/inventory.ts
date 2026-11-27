import type { InferSelectModel } from "drizzle-orm";
import type {
  inventoryItem,
  inventoryLevel,
  reservationItem,
  stockLocation,
  stockLocationAddress,
} from "../schema/inventory";

export type StockLocationRow = InferSelectModel<typeof stockLocation>;
export type StockLocationAddressRow = InferSelectModel<
  typeof stockLocationAddress
>;
export type InventoryItemRow = InferSelectModel<typeof inventoryItem>;
export type InventoryLevelRow = InferSelectModel<typeof inventoryLevel>;
export type ReservationItemRow = InferSelectModel<typeof reservationItem>;

export interface StockLocationAddressDTO {
  id: string;
  company: string | null;
  address_1: string | null;
  address_2: string | null;
  city: string | null;
  country_code: string | null;
  province: string | null;
  postal_code: string | null;
  phone: string | null;
  metadata: Record<string, unknown>;
}

export interface StockLocationDTO {
  id: string;
  name: string;
  address_id: string | null;
  address: StockLocationAddressDTO | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface InventoryLevelDTO {
  id: string;
  inventory_item_id: string;
  location_id: string;
  stocked_quantity: number;
  reserved_quantity: number;
  incoming_quantity: number;
  available_quantity: number;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface InventoryItemDTO {
  id: string;
  sku: string | null;
  origin_country: string | null;
  hs_code: string | null;
  mid_code: string | null;
  material: string | null;
  unit_of_measure: string | null;
  weight: number | null;
  length: number | null;
  height: number | null;
  width: number | null;
  requires_shipping: boolean;
  description: string | null;
  title: string | null;
  thumbnail: string | null;
  metadata: Record<string, unknown>;
  location_levels: InventoryLevelDTO[];
  created_at: string;
  updated_at: string;
}

export interface ReservationItemDTO {
  id: string;
  inventory_item_id: string;
  line_item_id: string | null;
  location_id: string;
  quantity: number;
  allow_backorder: boolean;
  external_id: string | null;
  description: string | null;
  created_by: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ProductVariantInventoryItemDTO {
  variant_id: string;
  inventory_item_id: string;
  required_quantity: number;
  inventory_item: InventoryItemDTO | null;
}

export function toStockLocationAddressDTO(
  row: StockLocationAddressRow
): StockLocationAddressDTO {
  return {
    id: row.id,
    company: row.company ?? null,
    address_1: row.address1 ?? null,
    address_2: row.address2 ?? null,
    city: row.city ?? null,
    country_code: row.countryCode ?? null,
    province: row.province ?? null,
    postal_code: row.postalCode ?? null,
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
    address_id: row.addressId ?? null,
    address: address ? toStockLocationAddressDTO(address) : null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toInventoryLevelDTO(row: InventoryLevelRow): InventoryLevelDTO {
  return {
    id: row.id,
    inventory_item_id: row.inventoryItemId,
    location_id: row.locationId,
    stocked_quantity: row.stockedQuantity,
    reserved_quantity: row.reservedQuantity,
    incoming_quantity: row.incomingQuantity,
    available_quantity: row.stockedQuantity - row.reservedQuantity,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toInventoryItemDTO(
  row: InventoryItemRow,
  levels: InventoryLevelRow[] = []
): InventoryItemDTO {
  return {
    id: row.id,
    sku: row.sku ?? null,
    origin_country: row.originCountry ?? null,
    hs_code: row.hsCode ?? null,
    mid_code: row.midCode ?? null,
    material: row.material ?? null,
    unit_of_measure: row.unitOfMeasure ?? null,
    weight: row.weight ?? null,
    length: row.length ?? null,
    height: row.height ?? null,
    width: row.width ?? null,
    requires_shipping: row.requiresShipping,
    description: row.description ?? null,
    title: row.title ?? null,
    thumbnail: row.thumbnail ?? null,
    metadata: row.metadata ?? {},
    location_levels: levels.map(toInventoryLevelDTO),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toReservationItemDTO(
  row: ReservationItemRow
): ReservationItemDTO {
  return {
    id: row.id,
    inventory_item_id: row.inventoryItemId,
    line_item_id: row.lineItemId ?? null,
    location_id: row.locationId,
    quantity: row.quantity,
    allow_backorder: row.allowBackorder,
    external_id: row.externalId ?? null,
    description: row.description ?? null,
    created_by: row.createdBy ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
