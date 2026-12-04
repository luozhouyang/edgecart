import { paymentCollection, CommerceError, inChunks, productVariant, productVariantInventoryItem, inventoryItem, inventoryLevel, newId, ID_PREFIX, storeSequence, order, idempotencyKey } from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { OrderPaymentStatus } from "@edgecart/contract";
import type { Metadata, MetadataValue, CartLineItemDTO, OrderDTO, CartAddressDTO, CartShippingMethodDTO } from "@edgecart/contract";
import { and, eq, inArray, isNull, desc, sql } from "drizzle-orm";
import { loadOrderDTOs } from "./reads";

const DISPLAY_ID_SEQUENCE = "order_display_id";

export const IDEMPOTENCY_LOCK_MS = 60_000;

export function newGuestToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `gt_${hex}`;
}

/**
 * Medusa parity: an order may only be created once the payment collection is
 * authorized (or captured).
 *
 * `authorized_amount` already includes captured funds, so a single comparison
 * covers authorized, partially captured, and completed collections. A cart
 * that grew after authorization fails here until the remainder is paid.
 *
 * Two documented deviations keep the gate honest:
 *
 * - A zero-total cart (fully discounted) needs no payment.
 * - Async methods that leave a session `pending_authorization` are *not*
 *   trusted: this platform's only external provider (Stripe manual capture)
 *   uses that state for every brand-new intent, so allowing it would let an
 *   unpaid cart complete. If a genuinely asynchronous method (bank transfer,
 *   OXXO) is added later, it must mark its session differently before it can
 *   open this path.
 */
export async function assertPaymentReadyForCheckout(
  db: CommerceDatabase,
  storeId: string,
  total: number,
  collection: typeof paymentCollection.$inferSelect | undefined
): Promise<void> {
  if (total <= 0) {
    return;
  }

  if (!collection) {
    throw new CommerceError(
      "conflict",
      "Payment must be authorized before checkout"
    );
  }

  if (collection.status === "canceled" || collection.status === "failed") {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collection.status}`
    );
  }

  if (collection.authorizedAmount >= total) {
    return;
  }

  throw new CommerceError(
    "conflict",
    "Payment must be authorized before checkout"
  );
}

export function resolveInitialPaymentStatus(
  collection: typeof paymentCollection.$inferSelect | undefined,
  total: number
): OrderPaymentStatus {
  if (!collection) {
    return "not_paid";
  }

  const amount = Math.max(
    total,
    collection.authorizedAmount,
    collection.capturedAmount
  );

  if (collection.refundedAmount > 0) {
    return collection.refundedAmount >= collection.capturedAmount
      ? "refunded"
      : "partially_refunded";
  }
  if (amount > 0 && collection.capturedAmount >= amount) {
    return "captured";
  }
  if (collection.capturedAmount > 0) {
    return "partially_captured";
  }
  if (amount > 0 && collection.authorizedAmount >= amount) {
    return "authorized";
  }
  if (collection.authorizedAmount > 0) {
    return "partially_authorized";
  }
  return "not_paid";
}

export type OrderInventoryAllocation = {
  item_id: string;
  inventory_item_id: string;
  location_id: string;
  quantity: number;
  allow_backorder?: boolean;
};

function isOrderInventoryAllocation(
  entry: MetadataValue
): entry is OrderInventoryAllocation {
  return (
    typeof entry === "object" &&
    entry !== null &&
    !Array.isArray(entry) &&
    typeof entry.item_id === "string" &&
    typeof entry.inventory_item_id === "string" &&
    typeof entry.location_id === "string" &&
    typeof entry.quantity === "number"
  );
}

export function readOrderAllocations(
  data: Metadata | null
): OrderInventoryAllocation[] {
  if (!data || !Array.isArray(data.inventory_allocations)) {
    return [];
  }
  return data.inventory_allocations.filter(isOrderInventoryAllocation);
}

export interface ReservationPlan {
  id: string;
  inventoryItemId: string;
  lineItemId: string;
  locationId: string;
  quantity: number;
  allowBackorder: boolean;
}

export async function planReservations(
  db: CommerceDatabase,
  storeId: string,
  items: CartLineItemDTO[],
  lineIdByItem: Map<string, string>,
  actorId?: string
): Promise<ReservationPlan[]> {
  const variantIds = Array.from(
    new Set(
      items
        .map((item) => item.variant_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  if (variantIds.length === 0) {
    return [];
  }

  const [variants, links] = await Promise.all([
    inChunks(variantIds, (part) =>
      db
        .select({
          id: productVariant.id,
          allowBackorder: productVariant.allowBackorder,
          manageInventory: productVariant.manageInventory,
        })
        .from(productVariant)
        .where(
          and(
            eq(productVariant.storeId, storeId),
            inArray(productVariant.id, part)
          )
        )
    ),
    inChunks(variantIds, (part) =>
      db
        .select({
          variantId: productVariantInventoryItem.variantId,
          inventoryItemId: productVariantInventoryItem.inventoryItemId,
          requiredQuantity: productVariantInventoryItem.requiredQuantity,
        })
        .from(productVariantInventoryItem)
        .innerJoin(
          inventoryItem,
          eq(inventoryItem.id, productVariantInventoryItem.inventoryItemId)
        )
        .where(
          and(
            inArray(productVariantInventoryItem.variantId, part),
            isNull(inventoryItem.deletedAt)
          )
        )
    ),
  ]);

  const allowBackorderByVariant = new Map(
    variants.map((variant) => [variant.id, variant.allowBackorder])
  );
  const managesInventoryByVariant = new Map(
    variants.map((variant) => [variant.id, variant.manageInventory])
  );

  const plans: ReservationPlan[] = [];

  for (const item of items) {
    if (!item.variant_id) continue;
    if (managesInventoryByVariant.get(item.variant_id) === false) continue;
    const itemLinks = links.filter(
      (link) => link.variantId === item.variant_id
    );
    if (itemLinks.length === 0) continue;

    const lineItemId = lineIdByItem.get(item.id)!;
    const allowBackorder =
      allowBackorderByVariant.get(item.variant_id) ?? false;

    for (const link of itemLinks) {
      const required = item.quantity * link.requiredQuantity;
      const levels = await db
        .select()
        .from(inventoryLevel)
        .where(
          and(
            eq(inventoryLevel.storeId, storeId),
            eq(inventoryLevel.inventoryItemId, link.inventoryItemId),
            isNull(inventoryLevel.deletedAt)
          )
        )
        .orderBy(
          desc(
            sql`${inventoryLevel.stockedQuantity} - ${inventoryLevel.reservedQuantity}`
          )
        );

      if (levels.length === 0) {
        throw new CommerceError(
          "invalid_data",
          `No inventory level configured for ${item.variant_sku ?? item.title}`
        );
      }

      const withEnough = levels.find(
        (level) => level.stockedQuantity - level.reservedQuantity >= required
      );

      if (withEnough) {
        plans.push({
          id: newId(ID_PREFIX.reservationItem),
          inventoryItemId: link.inventoryItemId,
          lineItemId,
          locationId: withEnough.locationId,
          quantity: required,
          allowBackorder,
        });
        continue;
      }

      if (allowBackorder) {
        plans.push({
          id: newId(ID_PREFIX.reservationItem),
          inventoryItemId: link.inventoryItemId,
          lineItemId,
          locationId: levels[0].locationId,
          quantity: required,
          allowBackorder,
        });
        continue;
      }

      // No single location has enough stock; split the reservation across
      // locations so total availability, not per-location availability, is
      // what limits the order.
      let remaining = required;
      let totalAvailable = 0;
      for (const level of levels) {
        const available = level.stockedQuantity - level.reservedQuantity;
        totalAvailable += Math.max(0, available);
        if (remaining <= 0 || available <= 0) {
          continue;
        }
        const take = Math.min(remaining, available);
        plans.push({
          id: newId(ID_PREFIX.reservationItem),
          inventoryItemId: link.inventoryItemId,
          lineItemId,
          locationId: level.locationId,
          quantity: take,
          allowBackorder,
        });
        remaining -= take;
      }

      if (remaining > 0) {
        throw new CommerceError(
          "conflict",
          `Insufficient stock for ${item.variant_sku ?? item.title}: required ${required}, available ${totalAvailable}`
        );
      }
    }
  }

  return plans;
}

export async function nextDisplayId(
  db: CommerceDatabase,
  storeId: string
): Promise<number> {
  const [row] = await db
    .insert(storeSequence)
    .values({ storeId, name: DISPLAY_ID_SEQUENCE, value: 1 })
    .onConflictDoUpdate({
      target: [storeSequence.storeId, storeSequence.name],
      set: { value: sql`${storeSequence.value} + 1` },
    })
    .returning({ value: storeSequence.value });

  if (!row) {
    throw new CommerceError(
      "unexpected_state",
      "Could not allocate an order display_id"
    );
  }

  return row.value;
}

/**
 * Completion-path lookup. Only the checkout flow calls this, so the stored
 * guest token is attached: a retried `/complete` (lost response, replayed
 * idempotency row, or a reload after the order rows committed) must still
 * hand a guest the token that is their only way to read the order.
 */
export async function getOrderByCartId(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
): Promise<OrderDTO | null> {
  const [row] = await db
    .select()
    .from(order)
    .where(
      and(
        eq(order.storeId, storeId),
        eq(order.cartId, cartId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    return null;
  }

  const [dto] = await loadOrderDTOs(db, storeId, [row]);
  if (!dto) {
    return null;
  }
  return row.guestToken ? { ...dto, guest_token: row.guestToken } : dto;
}

export async function findIdempotency(
  db: CommerceDatabase,
  storeId: string,
  key: string,
  path: string
) {
  const [row] = await db
    .select()
    .from(idempotencyKey)
    .where(
      and(
        eq(idempotencyKey.storeId, storeId),
        eq(idempotencyKey.key, key),
        eq(idempotencyKey.requestPath, path)
      )
    )
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// row mapping
// ---------------------------------------------------------------------------

export function orderAddressValues(
  id: string,
  storeId: string,
  customerId: string | null,
  address: CartAddressDTO
) {
  return {
    id,
    storeId,
    customerId,
    company: address.company,
    firstName: address.first_name,
    lastName: address.last_name,
    address1: address.address_1,
    address2: address.address_2,
    city: address.city,
    countryCode: address.country_code,
    province: address.province,
    postalCode: address.postal_code,
    phone: address.phone,
    metadata: address.metadata,
  };
}

export function orderLineItemValues(
  id: string,
  orderId: string,
  storeId: string,
  item: CartLineItemDTO
) {
  return {
    id,
    storeId,
    orderId,
    title: item.title,
    subtitle: item.subtitle,
    thumbnail: item.thumbnail,
    quantity: item.quantity,
    variantId: item.variant_id,
    productId: item.product_id,
    productTitle: item.product_title,
    productDescription: item.product_description,
    productSubtitle: item.product_subtitle,
    productType: item.product_type,
    productTypeId: item.product_type_id,
    productCollection: item.product_collection,
    productHandle: item.product_handle,
    variantSku: item.variant_sku,
    variantBarcode: item.variant_barcode,
    variantTitle: item.variant_title,
    variantOptionValues: item.variant_option_values,
    requiresShipping: item.requires_shipping,
    isDiscountable: item.is_discountable,
    isGiftcard: item.is_giftcard,
    isTaxInclusive: item.is_tax_inclusive,
    isCustomPrice: item.is_custom_price,
    compareAtUnitPrice: item.compare_at_unit_price,
    unitPrice: item.unit_price,
    metadata: item.metadata,
  };
}

export function orderShippingMethodValues(
  id: string,
  orderId: string,
  storeId: string,
  method: CartShippingMethodDTO
) {
  return {
    id,
    storeId,
    orderId,
    name: method.name,
    description: method.description,
    amount: method.amount,
    isTaxInclusive: method.is_tax_inclusive,
    isCustomAmount: true,
    shippingOptionId: method.shipping_option_id,
    data: method.data,
    metadata: method.metadata,
  };
}
