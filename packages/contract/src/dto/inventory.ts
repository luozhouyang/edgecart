import type { Metadata } from "../common/metadata";

export interface InventoryLevelDTO {
  id: string;
  inventoryItemId: string;
  locationId: string;
  stockedQuantity: number;
  reservedQuantity: number;
  incomingQuantity: number;
  availableQuantity: number;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryItemDTO {
  id: string;
  sku: string | null;
  originCountry: string | null;
  hsCode: string | null;
  midCode: string | null;
  material: string | null;
  unitOfMeasure: string | null;
  weight: number | null;
  length: number | null;
  height: number | null;
  width: number | null;
  requiresShipping: boolean;
  description: string | null;
  title: string | null;
  thumbnail: string | null;
  metadata: Metadata;
  locationLevels: InventoryLevelDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface ProductVariantInventoryItemDTO {
  variantId: string;
  inventoryItemId: string;
  requiredQuantity: number;
  inventoryItem: InventoryItemDTO | null;
}

/** Reverse lookup row: the product/variant side of an inventory item link. */
export interface InventoryItemVariantDTO {
  variantId: string;
  productId: string;
  productTitle: string;
  variantTitle: string;
  sku: string | null;
  requiredQuantity: number;
}

export interface StockLocationAddressDTO {
  id: string;
  company: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  countryCode: string | null;
  province: string | null;
  postalCode: string | null;
  phone: string | null;
  metadata: Metadata;
}

export interface StockLocationDTO {
  id: string;
  name: string;
  addressId: string | null;
  address: StockLocationAddressDTO | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationItemDTO {
  id: string;
  inventoryItemId: string;
  lineItemId: string | null;
  locationId: string;
  quantity: number;
  allowBackorder: boolean;
  externalId: string | null;
  description: string | null;
  createdBy: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
