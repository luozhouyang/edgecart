import {
  paymentCollection,
  CommerceError,
  inChunks,
  promotion,
  campaign,
  productVariant,
  productVariantInventoryItem,
  inventoryItem,
  inventoryLevel,
  newId,
  ID_PREFIX,
  storeSequence,
  order,
  idempotencyKey,
  orderLineItem,
  orderItem,
  orderLineItemAdjustment,
  orderLineItemTaxLine,
  orderSummary,
  orderShippingMethod,
  orderShipping,
  orderShippingMethodAdjustment,
  orderShippingMethodTaxLine,
  MAX_GIFT_CARD_AMOUNT,
  MAX_GIFT_CARD_UNITS_PER_LINE,
  MAX_GIFT_CARD_UNITS_PER_ORDER,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { OrderPaymentStatus, OrderTotalsDTO } from "@edgecart/contract";
import type {
  Metadata,
  MetadataValue,
  CartLineItemDTO,
  CartDTO,
  OrderDTO,
  CartAddressDTO,
  CartShippingMethodDTO,
} from "@edgecart/contract";
import { and, eq, inArray, isNull, desc, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadOrderDTOs } from "./reads";

const DISPLAY_ID_SEQUENCE = "order_display_id";

export const IDEMPOTENCY_LOCK_MS = 60_000;

/**
 * Rejects bulk or oversized gift-card purchases before payment/checkout. The
 * post-payment issuance guard keeps the same limits, but this is the path a
 * buyer hits before an order or payment is committed.
 */
export function assertGiftCardUnitLimits(
  items: {
    isGiftcard: boolean;
    quantity: number;
    unitPrice?: number;
    adjustments?: { amount: number }[];
  }[]
): void {
  let total = 0;
  for (const item of items) {
    if (!item.isGiftcard || item.quantity <= 0) {
      continue;
    }
    if (item.quantity > MAX_GIFT_CARD_UNITS_PER_LINE) {
      throw new CommerceError(
        "invalid_data",
        `A gift card line cannot exceed ${MAX_GIFT_CARD_UNITS_PER_LINE} units`,
        "gift_card_quantity_exceeded"
      );
    }
    if (item.unitPrice !== undefined) {
      const adjustments = (item.adjustments ?? []).reduce(
        (sum, adjustment) => sum + adjustment.amount,
        0
      );
      const faceValue = item.unitPrice * item.quantity - adjustments;
      if (
        faceValue > 0 &&
        Math.ceil(faceValue / item.quantity) > MAX_GIFT_CARD_AMOUNT
      ) {
        throw new CommerceError(
          "invalid_data",
          `Gift card face value cannot exceed ${MAX_GIFT_CARD_AMOUNT}`,
          "gift_card_amount_exceeded"
        );
      }
    }
    total += item.quantity;
  }
  if (total > MAX_GIFT_CARD_UNITS_PER_ORDER) {
    throw new CommerceError(
      "invalid_data",
      `An order cannot contain more than ${MAX_GIFT_CARD_UNITS_PER_ORDER} gift-card units`,
      "gift_card_quantity_exceeded"
    );
  }
}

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

/**
 * Canonical order payment status shared with the SQL derivation in
 * `orderPaymentStatusSql`. Counters are gross lifetime totals, so the net
 * collected position is `captured_amount - refunded_amount`. When that net
 * still covers the order total (for example after a refund is re-collected,
 * or after the order shrinks), the order is `captured` rather than being
 * pinned to its refund history. Refund statuses only apply while the net
 * position falls short of the total.
 */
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
  const netCaptured =
    collection.capturedAmount - collection.refundedAmount;

  if (netCaptured > 0 && netCaptured >= total) {
    return "captured";
  }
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
  itemId: string;
  inventoryItemId: string;
  locationId: string;
  quantity: number;
  allowBackorder?: boolean;
};

function isOrderInventoryAllocation(
  entry: MetadataValue
): entry is OrderInventoryAllocation {
  return (
    typeof entry === "object" &&
    entry !== null &&
    !Array.isArray(entry) &&
    typeof entry.itemId === "string" &&
    typeof entry.inventoryItemId === "string" &&
    typeof entry.locationId === "string" &&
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
        .map((item) => item.variantId)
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
    if (!item.variantId) continue;
    if (managesInventoryByVariant.get(item.variantId) === false) continue;
    const itemLinks = links.filter(
      (link) => link.variantId === item.variantId
    );
    if (itemLinks.length === 0) continue;

    const lineItemId = lineIdByItem.get(item.id)!;
    const allowBackorder =
      allowBackorderByVariant.get(item.variantId) ?? false;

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
          `No inventory level configured for ${item.variantSku ?? item.title}`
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
          `Insufficient stock for ${item.variantSku ?? item.title}: required ${required}, available ${totalAvailable}`
        );
      }
    }
  }

  return plans;
}

/**
 * Allocates the next store-scoped order `display_id`.
 *
 * The increment happens in the insert itself, so concurrent checkouts and
 * draft conversions cannot read the same value and collide on
 * `uq_order_store_display_id`.
 */
export async function allocateOrderDisplayId(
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
  return row.guestToken ? { ...dto, guestToken: row.guestToken } : dto;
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
    firstName: address.firstName,
    lastName: address.lastName,
    address1: address.address1,
    address2: address.address2,
    city: address.city,
    countryCode: address.countryCode,
    province: address.province,
    postalCode: address.postalCode,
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
    variantId: item.variantId,
    productId: item.productId,
    productTitle: item.productTitle,
    productDescription: item.productDescription,
    productSubtitle: item.productSubtitle,
    productType: item.productType,
    productTypeId: item.productTypeId,
    productCollection: item.productCollection,
    productHandle: item.productHandle,
    variantSku: item.variantSku,
    variantBarcode: item.variantBarcode,
    variantTitle: item.variantTitle,
    variantOptionValues: item.variantOptionValues,
    requiresShipping: item.requiresShipping,
    isDiscountable: item.isDiscountable,
    isGiftcard: item.isGiftcard,
    isTaxInclusive: item.isTaxInclusive,
    isCustomPrice: item.isCustomPrice,
    compareAtUnitPrice: item.compareAtUnitPrice,
    unitPrice: item.unitPrice,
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
    isTaxInclusive: method.isTaxInclusive,
    isCustomAmount: true,
    shippingOptionId: method.shippingOptionId,
    data: method.data,
    metadata: method.metadata,
  };
}

// ---------------------------------------------------------------------------
// order materialization
// ---------------------------------------------------------------------------

export interface OrderMaterializationInput {
  storeId: string;
  cart: CartDTO;
  orderId: string;
  /**
   * Cart id recorded on the order header. Defaults to `cart.id`; checkout
   * passes the requested cart id explicitly so a pricing overlay cannot swap
   * the cart the order points at.
   */
  cartId?: string;
  /**
   * Checkout only: the display id allocated before the order row is inserted.
   * Draft conversion passes the draft's existing id, which is never rewritten.
   */
  displayId: number;
  guestToken: string | null;
  initialPaymentStatus: OrderPaymentStatus;
  /**
   * `checkout` inserts the order row; `draft` turns an existing draft order
   * row into the materialized snapshot in place.
   */
  mode: "checkout" | "draft";
  /**
   * Draft only: the status the materialized order starts in. Manual payment
   * conversion starts completed; pending conversion starts pending. Setting
   * it here keeps the only status write inside the draft-guarded update.
   */
  draftFinalStatus?: "completed" | "pending";
  lineIdByItem: Map<string, string>;
  /**
   * Buyer email. Checkout passes the address validated before any pricing
   * overlay; draft conversion defaults to the cart email. Lowercased here.
   */
  email?: string | null;
  noNotification?: boolean;
  /**
   * Address snapshot ids. Checkout creates the order address rows just before
   * materializing; draft conversion must insert them the same way.
   */
  shippingAddressId?: string | null;
  billingAddressId?: string | null;
}

/**
 * Statements that turn a priced cart into an order snapshot: header, line
 * items and their versions, adjustments, tax lines, totals and shipping
 * methods. Draft conversion and checkout share this so both produce the same
 * shape. The caller owns the surrounding batch (cart completion, payment
 * collection, promotions, reservations, outbox).
 */
export function buildOrderMaterializationStatements(
  db: CommerceDatabase,
  input: OrderMaterializationInput
): BatchItem<"sqlite">[] {
  const { cart, storeId, orderId } = input;
  const orderCartId = input.cartId ?? cart.id;
  const orderEmail =
    (input.email !== undefined ? input.email : cart.email)?.toLowerCase() ??
    null;
  const statements: BatchItem<"sqlite">[] = [];

  if (input.mode === "checkout") {
    statements.push(
      db.insert(order).values({
        id: orderId,
        storeId,
        cartId: orderCartId,
        displayId: input.displayId,
        customDisplayId: null,
        regionId: cart.regionId,
        customerId: cart.customerId,
        salesChannelId: cart.salesChannelId,
        version: 1,
        status: "pending",
        paymentStatus: input.initialPaymentStatus,
        isDraftOrder: false,
        email: orderEmail,
        currencyCode: cart.currencyCode,
        locale: cart.locale,
        noNotification: null,
        metadata: cart.metadata,
        guestToken: input.guestToken,
        shippingAddressId: input.shippingAddressId ?? null,
        billingAddressId: input.billingAddressId ?? null,
      })
    );
  } else {
    // The status predicate is the last line of defence. Callers must load the
    // draft and reject non-draft orders before building the batch: a 0-row
    // update is not observable inside a D1 batch.
    statements.push(
      db
        .update(order)
        .set({
          status: input.draftFinalStatus ?? "pending",
          paymentStatus: input.initialPaymentStatus,
          // The draft stays at version 1. The version trigger only fires on
          // `UPDATE OF version`, so leaving the column out lets drafts made
          // before this materialization path existed convert unchanged.
          regionId: cart.regionId,
          customerId: cart.customerId,
          salesChannelId: cart.salesChannelId,
          currencyCode: cart.currencyCode,
          locale: cart.locale,
          isDraftOrder: false,
          email: orderEmail,
          noNotification: input.noNotification ?? null,
          shippingAddressId: input.shippingAddressId ?? null,
          billingAddressId: input.billingAddressId ?? null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(order.storeId, storeId),
            eq(order.id, orderId),
            eq(order.status, "draft")
          )
        )
    );
  }

  for (const item of cart.items) {
    const lineId = input.lineIdByItem.get(item.id)!;

    statements.push(
      db.insert(orderLineItem).values(
        orderLineItemValues(lineId, orderId, storeId, item)
      )
    );
    statements.push(
      db.insert(orderItem).values({
        id: newId(ID_PREFIX.orderItem),
        storeId,
        orderId,
        itemId: lineId,
        version: 1,
        unitPrice: item.unitPrice,
        compareAtUnitPrice: item.compareAtUnitPrice,
        quantity: item.quantity,
      })
    );

    for (const adjustment of item.adjustments) {
      statements.push(
        db.insert(orderLineItemAdjustment).values({
          id: newId(ID_PREFIX.orderLineItemAdjustment),
          storeId,
          orderId,
          itemId: lineId,
          code: adjustment.code,
          promotionId: adjustment.promotionId,
          amount: adjustment.amount,
          isTaxInclusive: adjustment.isTaxInclusive,
          description: adjustment.description,
          providerId: adjustment.providerId,
        })
      );
    }
    for (const taxLine of item.taxLines) {
      statements.push(
        db.insert(orderLineItemTaxLine).values({
          id: newId(ID_PREFIX.orderLineItemTaxLine),
          storeId,
          orderId,
          itemId: lineId,
          description: taxLine.description,
          code: taxLine.code,
          rate: taxLine.rate,
          providerId: taxLine.providerId,
          taxRateId: taxLine.taxRateId,
        })
      );
    }
  }

  const totals: OrderTotalsDTO = {
    itemTotal: cart.itemTotal,
    itemSubtotal: cart.itemSubtotal,
    itemTaxTotal: cart.itemTaxTotal,
    originalItemTotal: cart.originalItemTotal,
    originalItemSubtotal: cart.originalItemSubtotal,
    originalItemTaxTotal: cart.originalItemTaxTotal,
    shippingTotal: cart.shippingTotal,
    shippingSubtotal: cart.shippingSubtotal,
    shippingTaxTotal: cart.shippingTaxTotal,
    originalShippingTotal: cart.originalShippingTotal,
    originalShippingSubtotal: cart.originalShippingSubtotal,
    originalShippingTaxTotal: cart.originalShippingTaxTotal,
    discountTotal: cart.discountTotal,
    discountTaxTotal: cart.discountTaxTotal,
    giftCardTotal: cart.giftCardTotal,
    giftCardTaxTotal: cart.giftCardTaxTotal,
    total: cart.total,
    subtotal: cart.subtotal,
    taxTotal: cart.taxTotal,
  };

  statements.push(
    db.insert(orderSummary).values({
      id: newId(ID_PREFIX.orderSummary),
      storeId,
      orderId,
      version: 1,
      totals,
    })
  );

  for (const method of cart.shippingMethods) {
    const methodId = newId(ID_PREFIX.orderShippingMethod);

    statements.push(
      db.insert(orderShippingMethod).values(
        orderShippingMethodValues(methodId, orderId, storeId, method)
      )
    );
    statements.push(
      db.insert(orderShipping).values({
        id: newId(ID_PREFIX.orderShipping),
        storeId,
        orderId,
        version: 1,
        shippingMethodId: methodId,
      })
    );

    for (const adjustment of method.adjustments) {
      statements.push(
        db.insert(orderShippingMethodAdjustment).values({
          id: newId(ID_PREFIX.orderShippingMethodAdjustment),
          storeId,
          orderId,
          shippingMethodId: methodId,
          code: adjustment.code,
          promotionId: adjustment.promotionId,
          amount: adjustment.amount,
          isTaxInclusive: adjustment.isTaxInclusive,
          description: adjustment.description,
          providerId: adjustment.providerId,
        })
      );
    }
    for (const taxLine of method.taxLines) {
      statements.push(
        db.insert(orderShippingMethodTaxLine).values({
          id: newId(ID_PREFIX.orderShippingMethodTaxLine),
          storeId,
          orderId,
          shippingMethodId: methodId,
          description: taxLine.description,
          code: taxLine.code,
          rate: taxLine.rate,
          providerId: taxLine.providerId,
          taxRateId: taxLine.taxRateId,
        })
      );
    }
  }

  return statements;
}

/**
 * Statements that consume promotion usage and campaign budget for a cart.
 *
 * Checkout and draft conversion share this so an order created either way is
 * counted exactly once; cancellation reverses the same counters from the
 * materialized adjustments.
 */
export async function buildPromotionUsageStatements(
  db: CommerceDatabase,
  storeId: string,
  cart: CartDTO
): Promise<BatchItem<"sqlite">[]> {
  const statements: BatchItem<"sqlite">[] = [];

  if (cart.promotions.length === 0) {
    return statements;
  }

  const promotionRows = await inChunks(
    cart.promotions.map((entry) => entry.id),
    (part) =>
      db
        .select()
        .from(promotion)
        .where(
          and(
            eq(promotion.storeId, storeId),
            inArray(promotion.id, part)
          )
        )
  );
  const promotionById = new Map(promotionRows.map((row) => [row.id, row]));

  const campaignIds = promotionRows
    .map((row) => row.campaignId)
    .filter((id): id is string => Boolean(id));
  const campaignRows =
    campaignIds.length > 0
      ? await inChunks(campaignIds, (part) =>
          db
            .select()
            .from(campaign)
            .where(
              and(
                eq(campaign.storeId, storeId),
                inArray(campaign.id, part)
              )
            )
        )
      : [];
  const campaignById = new Map(campaignRows.map((row) => [row.id, row]));

  for (const applied of cart.promotions) {
    const promotionRow = promotionById.get(applied.id);
    if (!promotionRow) {
      continue;
    }

    statements.push(
      db
        .update(promotion)
        .set({ used: sql`${promotion.used} + 1` })
        .where(
          and(
            eq(promotion.id, promotionRow.id),
            eq(promotion.storeId, storeId)
          )
        )
    );

    const campaignRow = promotionRow.campaignId
      ? campaignById.get(promotionRow.campaignId)
      : null;
    if (campaignRow?.budgetType) {
      const increment =
        campaignRow.budgetType === "spend" ? applied.amount : 1;
      statements.push(
        db
          .update(campaign)
          .set({
            budgetUsed: sql`${campaign.budgetUsed} + ${increment}`,
          })
          .where(
            and(
              eq(campaign.id, campaignRow.id),
              eq(campaign.storeId, storeId)
            )
          )
      );
    }
  }

  return statements;
}
