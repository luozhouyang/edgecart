import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  like,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { chunk, inChunks } from "../common/chunks";
import {
  CommerceError,
  errorMatchesConstraint,
  isUniqueViolation,
} from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import type { ListParams } from "../common/pagination";
import {
  computeAggregateTotals,
  computeAmountTotals,
} from "../common/totals";
import type { CommerceDatabase } from "../db";
import type {
  CartAddressDTO,
  CartLineItemDTO,
  CartShippingMethodDTO,
} from "../dto/cart";
import {
  toOrderDTO,
  toOrderLineItemDTO,
  toOrderShippingMethodDTO,
  toOrderSummaryDTO,
  type OrderDTO,
  type OrderRow,
  type OrderSummaryRow,
  type OrderTotalsDTO,
} from "../dto/order";
import { cart as cartTable } from "../schema/cart";
import { customer } from "../schema/customer";
import { idempotencyKey } from "../schema/idempotency";
import {
  inventoryItem,
  inventoryLevel,
  productVariantInventoryItem,
  reservationItem,
} from "../schema/inventory";
import { productVariant } from "../schema/catalog";
import {
  order,
  orderAddress,
  orderItem,
  orderLineItem,
  orderLineItemAdjustment,
  orderLineItemTaxLine,
  orderShipping,
  orderShippingMethod,
  orderShippingMethodAdjustment,
  orderShippingMethodTaxLine,
  orderSummary,
  storeSequence,
  type OrderPaymentStatus,
} from "../schema/order";
import {
  fulfillment as fulfillmentTable,
  fulfillmentItem,
} from "../schema/fulfillment";
import {
  capture,
  payment,
  paymentCollection,
  paymentSession,
  refund,
} from "../schema/payment";
import { campaign, promotion } from "../schema/promotion";
import { getCartForStore } from "./cart";
import { buildOutboxEventStatement } from "./observability";
import { cancelActivePaymentSessionsForAmountChange } from "./payment-reconcile";
import type { PaymentProviderOptions } from "./payment-provider";

const DISPLAY_ID_SEQUENCE = "order_display_id";
const IDEMPOTENCY_LOCK_MS = 60_000;

export interface OrderListResult {
  orders: OrderDTO[];
  count: number;
}

export interface OrderListFilters {
  status?: string;
  customerId?: string;
  email?: string;
  withDeleted?: boolean;
  extra?: SQL[];
}

export interface CompleteCartOptions extends PaymentProviderOptions {
  idempotencyKey?: string;
  requestPath: string;
  requestMethod: string;
  actorId?: string;
}

export async function completeCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  options: CompleteCartOptions
): Promise<OrderDTO> {
  const key = options.idempotencyKey?.trim();
  let idemId: string | null = null;

  if (key) {
    const existing = await findIdempotency(
      db,
      storeId,
      key,
      options.requestPath
    );

    if (existing) {
      if (existing.responseBody) {
        return JSON.parse(existing.responseBody) as OrderDTO;
      }

      const lockedAt = existing.lockedAt?.getTime() ?? 0;
      if (Date.now() - lockedAt < IDEMPOTENCY_LOCK_MS) {
        throw new CommerceError(
          "conflict",
          "A request with this Idempotency-Key is already in progress"
        );
      }

      await db
        .update(idempotencyKey)
        .set({ lockedAt: new Date() })
        .where(eq(idempotencyKey.id, existing.id));
      idemId = existing.id;
    } else {
      const id = newId(ID_PREFIX.idempotencyKey);
      try {
        await db.insert(idempotencyKey).values({
          id,
          storeId,
          key,
          requestPath: options.requestPath,
          requestMethod: options.requestMethod,
          lockedAt: new Date(),
        });
        idemId = id;
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
        const raced = await findIdempotency(
          db,
          storeId,
          key,
          options.requestPath
        );
        if (raced?.responseBody) {
          return JSON.parse(raced.responseBody) as OrderDTO;
        }
        throw new CommerceError(
          "conflict",
          "A request with this Idempotency-Key is already in progress"
        );
      }
    }
  }

  try {
    const result = await performCheckout(
      db,
      storeId,
      cartId,
      options
    );

    if (idemId) {
      await db
        .update(idempotencyKey)
        .set({
          responseCode: 200,
          responseBody: JSON.stringify(result),
          lockedAt: null,
        })
        .where(eq(idempotencyKey.id, idemId));
    }

    return result;
  } catch (error) {
    if (idemId) {
      try {
        await db
          .delete(idempotencyKey)
          .where(eq(idempotencyKey.id, idemId));
      } catch {
        // Best effort: allow the caller to retry with the same key.
      }
    }
    throw error;
  }
}

export async function getOrderById(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  options: { withDeleted?: boolean } = {}
): Promise<OrderDTO> {
  const conditions: SQL[] = [eq(order.id, orderId), eq(order.storeId, storeId)];
  if (!options.withDeleted) {
    conditions.push(isNull(order.deletedAt));
  }

  const [row] = await db
    .select()
    .from(order)
    .where(and(...conditions))
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order not found");
  }

  const [dto] = await loadOrderDTOs(db, storeId, [row]);
  return dto;
}

/**
 * Guest access token for notification links.
 *
 * Admin and storefront API responses never expose this bearer token; it is
 * read only to build the order link in transactional email addressed to the
 * buyer.
 */
export async function getOrderGuestTokenForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<string | null> {
  const [row] = await db
    .select({ guestToken: order.guestToken })
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  return row?.guestToken ?? null;
}

export interface OrderBuyerAccess {
  customerId?: string | null;
  guestToken?: string | null;
}

/**
 * Storefront order read authorization. An order belongs either to a signed-in
 * customer or to a guest holding the one-time token returned at checkout.
 * Unauthorized reads return not_found so order existence is not leaked.
 */
export async function getOrderForBuyer(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  access: OrderBuyerAccess
): Promise<OrderDTO> {
  const [row] = await db
    .select()
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order not found");
  }

  const customerMatches =
    row.customerId !== null &&
    access.customerId !== null &&
    access.customerId !== undefined &&
    row.customerId === access.customerId;
  const guestMatches =
    row.customerId === null &&
    row.guestToken !== null &&
    access.guestToken !== null &&
    access.guestToken !== undefined &&
    row.guestToken === access.guestToken;

  if (!customerMatches && !guestMatches) {
    throw new CommerceError("not_found", "Order not found");
  }

  const [dto] = await loadOrderDTOs(db, storeId, [row]);
  return dto;
}

/**
 * Claims a guest order for the signed-in customer. Equivalent to Medusa's
 * order-transfer acceptance for the common self-claim case: ownership is
 * proven by the verified customer session plus a case-insensitive match on the
 * order email. The guest token is revoked so it can no longer read the order.
 */
export async function claimGuestOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  customerId: string
): Promise<OrderDTO> {
  const [orderRow] = await db
    .select()
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!orderRow) {
    throw new CommerceError("not_found", "Order not found");
  }

  if (orderRow.customerId) {
    if (orderRow.customerId === customerId) {
      return await getOrderById(db, storeId, orderId);
    }
    throw new CommerceError(
      "conflict",
      "Order already belongs to another customer"
    );
  }

  const [customerRow] = await db
    .select({ email: customer.email })
    .from(customer)
    .where(
      and(
        eq(customer.id, customerId),
        eq(customer.storeId, storeId),
        isNull(customer.deletedAt)
      )
    )
    .limit(1);

  if (!customerRow) {
    throw new CommerceError("not_found", "Customer not found");
  }

  const orderEmail = orderRow.email?.trim().toLowerCase() ?? null;
  const customerEmail = customerRow.email?.trim().toLowerCase() ?? null;

  if (!orderEmail || !customerEmail || orderEmail !== customerEmail) {
    throw new CommerceError(
      "not_allowed",
      "Order email does not match the signed-in customer"
    );
  }

  await db.batch([
    db
      .update(order)
      .set({ customerId, guestToken: null })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.storeId, storeId),
          isNull(order.customerId)
        )
      ),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.claimed",
      aggregateType: "order",
      aggregateId: orderId,
      payload: {
        order_id: orderId,
        customer_id: customerId,
      },
    }),
  ] as never);

  const [claimed] = await db
    .select({ customerId: order.customerId })
    .from(order)
    .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    .limit(1);

  if (claimed?.customerId !== customerId) {
    throw new CommerceError(
      "conflict",
      "Order was claimed by another customer"
    );
  }

  return await getOrderById(db, storeId, orderId);
}

export async function listOrdersForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: OrderListFilters = {}
): Promise<OrderListResult> {
  const conditions: SQL[] = [eq(order.storeId, storeId)];
  if (!filters.withDeleted) {
    conditions.push(isNull(order.deletedAt));
  }

  if (params.q) {
    conditions.push(like(order.email, `%${params.q}%`));
  }
  if (filters.status) {
    conditions.push(eq(order.status, filters.status as never));
  }
  if (filters.customerId) {
    conditions.push(eq(order.customerId, filters.customerId));
  }
  if (filters.email) {
    conditions.push(eq(order.email, filters.email.toLowerCase()));
  }
  if (filters.extra?.length) {
    conditions.push(...filters.extra);
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(order)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? order.updatedAt
      : params.order?.field === "display_id"
        ? order.displayId
        : order.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(order)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    orders: await loadOrderDTOs(db, storeId, rows),
    count: Number(value),
  };
}

/**
 * Cancels an unpaid order and releases its inventory reservations in one
 * batch. Completed orders must be returned/refunded instead.
 */
export async function cancelOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  options: PaymentProviderOptions = {}
): Promise<OrderDTO> {
  const orderRow = await getOrderRowForMutation(db, storeId, orderId);

  if (orderRow.status === "canceled") {
    throw new CommerceError("conflict", "Order is already canceled");
  }
  if (orderRow.status === "completed") {
    throw new CommerceError(
      "conflict",
      "Completed orders require a return instead of cancellation"
    );
  }
  if (orderRow.status === "archived") {
    throw new CommerceError("conflict", "Order is archived");
  }

  const now = new Date();
  const statements: unknown[] = [];

  // ------------------------------------------------------------------
  // Payments: captured money must be refunded first; authorize-only money
  // is canceled together with the order.
  // ------------------------------------------------------------------
  const [collection] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        or(
          eq(paymentCollection.orderId, orderId),
          eq(paymentCollection.cartId, orderRow.cartId)
        )
      )
    )
    .limit(1);

  let capturedTotal = 0;
  let refundedTotal = 0;
  let canceledPayments = 0;
  let orderPaymentStatus: OrderPaymentStatus | null = null;

  if (collection) {
    const paymentRows = await db
      .select()
      .from(payment)
      .where(
        and(
          eq(payment.storeId, storeId),
          eq(payment.paymentCollectionId, collection.id)
        )
      );
    const paymentIds = paymentRows.map((row) => row.id);

    const [captures, refunds] = await Promise.all([
      paymentIds.length > 0
        ? inChunks(paymentIds, (part) =>
            db
              .select()
              .from(capture)
              .where(
                and(
                  eq(capture.storeId, storeId),
                  inArray(capture.paymentId, part)
                )
              )
          )
        : Promise.resolve([]),
      paymentIds.length > 0
        ? inChunks(paymentIds, (part) =>
            db
              .select()
              .from(refund)
              .where(
                and(
                  eq(refund.storeId, storeId),
                  inArray(refund.paymentId, part)
                )
              )
          )
        : Promise.resolve([]),
    ]);

    capturedTotal = captures.reduce((sum, row) => sum + row.amount, 0);
    refundedTotal = refunds
      .filter((row) => row.status === "succeeded")
      .reduce((sum, row) => sum + row.amount, 0);

    if (capturedTotal > refundedTotal) {
      throw new CommerceError(
        "conflict",
        "Refund captured payments before canceling the order"
      );
    }

    // Void uncaptured authorizations at the provider before the local rows
    // are canceled. Otherwise funds stay on hold after the order is canceled.
    if (capturedTotal === 0) {
      const sessionRows = await db
        .select()
        .from(paymentSession)
        .where(
          and(
            eq(paymentSession.storeId, storeId),
            eq(paymentSession.paymentCollectionId, collection.id)
          )
        );
      const sessionsWithPayments = new Set(
        paymentRows
          .map((row) => row.paymentSessionId)
          .filter((id): id is string => Boolean(id))
      );

      const authorizations = [
        ...paymentRows
          .filter((row) => !row.canceledAt)
          .map((row) => ({
            providerId: row.providerId,
            paymentId: row.id,
            sessionId: null,
            data: row.data,
          })),
        ...sessionRows
          .filter(
            (row) =>
              !sessionsWithPayments.has(row.id) &&
              ["pending", "requires_more", "pending_authorization"].includes(
                row.status
              )
          )
          .map((row) => ({
            providerId: row.providerId,
            paymentId: null,
            sessionId: row.id,
            data: row.data,
          })),
      ];

      for (const authorization of authorizations) {
        if (authorization.providerId === "manual") {
          continue;
        }
        const provider = options.resolveProvider?.(
          authorization.providerId
        );
        if (!provider) {
          throw new CommerceError(
            "invalid_data",
            `Payment provider is not configured: ${authorization.providerId}`
          );
        }
        if (!provider.cancelAuthorization) {
          throw new CommerceError(
            "invalid_data",
            `Payment provider cannot cancel authorizations: ${provider.id}`
          );
        }
        await provider.cancelAuthorization({
          storeId,
          collectionId: collection.id,
          paymentId: authorization.paymentId,
          sessionId: authorization.sessionId,
          data: authorization.data,
        });
      }
    }

    const activePaymentIds = paymentRows
      .filter((row) => !row.canceledAt)
      .map((row) => row.id);

    if (activePaymentIds.length > 0 && capturedTotal === 0) {
      canceledPayments = activePaymentIds.length;
      for (const part of chunk(activePaymentIds)) {
        statements.push(
          db
            .update(payment)
            .set({ canceledAt: now })
            .where(
              and(
                eq(payment.storeId, storeId),
                inArray(payment.id, part)
              )
            )
        );
      }
      statements.push(
        db
          .update(paymentSession)
          .set({ status: "canceled" })
          .where(
            and(
              eq(paymentSession.storeId, storeId),
              eq(paymentSession.paymentCollectionId, collection.id),
              inArray(paymentSession.status, [
                "pending",
                "requires_more",
                "pending_authorization",
                "authorized",
              ])
            )
          ),
        db
          .update(paymentCollection)
          .set({ authorizedAmount: 0 })
          .where(
            and(
              eq(paymentCollection.id, collection.id),
              eq(paymentCollection.storeId, storeId)
            )
          )
      );
    }

    statements.push(
      db
        .update(paymentCollection)
        .set({ status: "canceled" })
        .where(
          and(
            eq(paymentCollection.id, collection.id),
            eq(paymentCollection.storeId, storeId)
          )
        )
    );

    orderPaymentStatus = capturedTotal > 0 ? "refunded" : "canceled";
  }

  // ------------------------------------------------------------------
  // Fulfillments: unshipped fulfillments are canceled and their inventory
  // allocations are returned to stock and reserved again.
  // ------------------------------------------------------------------
  const fulfillmentRows = await db
    .select()
    .from(fulfillmentTable)
    .where(
      and(
        eq(fulfillmentTable.storeId, storeId),
        eq(fulfillmentTable.orderId, orderId),
        isNull(fulfillmentTable.deletedAt),
        isNull(fulfillmentTable.canceledAt)
      )
    );

  if (
    fulfillmentRows.some(
      (row) => row.shippedAt !== null || row.deliveredAt !== null
    )
  ) {
    throw new CommerceError(
      "conflict",
      "Cancel or return shipped fulfillments before canceling the order"
    );
  }

  let restoredAllocations = 0;
  if (fulfillmentRows.length > 0) {
    const fulfillmentIds = fulfillmentRows.map((row) => row.id);
    const [fulfillmentItems, orderItemRows] = await Promise.all([
      inChunks(fulfillmentIds, (part) =>
        db
          .select()
          .from(fulfillmentItem)
          .where(
            and(
              eq(fulfillmentItem.storeId, storeId),
              inArray(fulfillmentItem.fulfillmentId, part)
            )
          )
      ),
      db
        .select()
        .from(orderItem)
        .where(
          and(eq(orderItem.storeId, storeId), eq(orderItem.orderId, orderId))
        ),
    ]);

    const latestByLine = new Map<string, (typeof orderItemRows)[number]>();
    for (const row of orderItemRows) {
      const current = latestByLine.get(row.itemId);
      if (!current || row.version > current.version) {
        latestByLine.set(row.itemId, row);
      }
    }

    for (const fulfillmentRow of fulfillmentRows) {
      const allocations = readOrderAllocations(fulfillmentRow.data);
      for (const allocation of allocations) {
        statements.push(
          db
            .update(inventoryLevel)
            .set({
              stockedQuantity: sql`${inventoryLevel.stockedQuantity} + ${allocation.quantity}`,
            })
            .where(
              and(
                eq(inventoryLevel.storeId, storeId),
                eq(
                  inventoryLevel.inventoryItemId,
                  allocation.inventory_item_id
                ),
                eq(inventoryLevel.locationId, allocation.location_id),
                isNull(inventoryLevel.deletedAt)
              )
            )
        );
        restoredAllocations += 1;
      }

      for (const item of fulfillmentItems.filter(
        (entry) => entry.fulfillmentId === fulfillmentRow.id
      )) {
        const current = latestByLine.get(item.itemId);
        if (!current) {
          continue;
        }
        statements.push(
          db
            .update(orderItem)
            .set({
              fulfilledQuantity: sql`CASE
                WHEN ${orderItem.fulfilledQuantity} > ${item.quantity}
                THEN ${orderItem.fulfilledQuantity} - ${item.quantity}
                ELSE 0
              END`,
            })
            .where(eq(orderItem.id, current.id))
        );
      }

      statements.push(
        db
          .update(fulfillmentTable)
          .set({ canceledAt: now })
          .where(eq(fulfillmentTable.id, fulfillmentRow.id))
      );
    }
  }

  // ------------------------------------------------------------------
  // Remaining reservations from checkout are released.
  // ------------------------------------------------------------------
  const reservations = await db
    .select({ id: reservationItem.id })
    .from(reservationItem)
    .innerJoin(
      orderLineItem,
      eq(reservationItem.lineItemId, orderLineItem.id)
    )
    .where(
      and(
        eq(reservationItem.storeId, storeId),
        eq(orderLineItem.orderId, orderId),
        isNull(reservationItem.deletedAt)
      )
    );

  for (const reservation of reservations) {
    statements.push(
      db
        .update(reservationItem)
        .set({ deletedAt: now })
        .where(eq(reservationItem.id, reservation.id))
    );
  }

  // ------------------------------------------------------------------
  // Promotion usage and campaign budget consumed by this order are returned.
  // ------------------------------------------------------------------
  const [lineAdjustments, methodAdjustments] = await Promise.all([
    db
      .select({
        promotionId: orderLineItemAdjustment.promotionId,
        amount: orderLineItemAdjustment.amount,
      })
      .from(orderLineItemAdjustment)
      .where(
        and(
          eq(orderLineItemAdjustment.storeId, storeId),
          eq(orderLineItemAdjustment.orderId, orderId)
        )
      ),
    db
      .select({
        promotionId: orderShippingMethodAdjustment.promotionId,
        amount: orderShippingMethodAdjustment.amount,
      })
      .from(orderShippingMethodAdjustment)
      .where(
        and(
          eq(orderShippingMethodAdjustment.storeId, storeId),
          eq(orderShippingMethodAdjustment.orderId, orderId)
        )
      ),
  ]);

  const promotionUsage = new Map<string, number>();
  for (const adjustment of [...lineAdjustments, ...methodAdjustments]) {
    if (!adjustment.promotionId) {
      continue;
    }
    promotionUsage.set(
      adjustment.promotionId,
      (promotionUsage.get(adjustment.promotionId) ?? 0) + adjustment.amount
    );
  }

  if (promotionUsage.size > 0) {
    const promotionIds = Array.from(promotionUsage.keys());
    const promotionRows = await inChunks(promotionIds, (part) =>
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

    for (const promotionRow of promotionRows) {
      statements.push(
        db
          .update(promotion)
          .set({
            used: sql`MAX(0, ${promotion.used} - 1)`,
          })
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
      if (!campaignRow?.budgetType) {
        continue;
      }
      const decrement =
        campaignRow.budgetType === "spend"
          ? (promotionUsage.get(promotionRow.id) ?? 0)
          : 1;
      statements.push(
        db
          .update(campaign)
          .set({
            budgetUsed: sql`MAX(0, ${campaign.budgetUsed} - ${decrement})`,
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

  statements.push(
    db
      .update(order)
      .set({
        status: "canceled",
        canceledAt: now,
        fulfillmentStatus: "canceled",
        ...(orderPaymentStatus ? { paymentStatus: orderPaymentStatus } : {}),
      })
      .where(and(eq(order.id, orderId), eq(order.storeId, storeId))),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.canceled",
      aggregateType: "order",
      aggregateId: orderId,
      payload: {
        order_id: orderId,
        canceled_payments: canceledPayments,
        canceled_fulfillments: fulfillmentRows.length,
        restored_allocations: restoredAllocations,
        released_reservations: reservations.length,
      },
    })
  );

  await db.batch(statements as never);
  return await getOrderById(db, storeId, orderId);
}

export async function archiveOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderDTO> {
  const orderRow = await getOrderRowForMutation(db, storeId, orderId);

  if (orderRow.status === "archived") {
    throw new CommerceError("conflict", "Order is already archived");
  }
  if (
    orderRow.status !== "completed" &&
    orderRow.status !== "canceled"
  ) {
    throw new CommerceError(
      "conflict",
      "Only completed or canceled orders can be archived"
    );
  }

  const now = new Date();
  await db.batch([
    db
      .update(order)
      .set({ status: "archived" })
      .where(and(eq(order.id, orderId), eq(order.storeId, storeId))),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.archived",
      aggregateType: "order",
      aggregateId: orderId,
      payload: { order_id: orderId, archived_at: now.toISOString() },
    }),
  ] as never);

  return await getOrderById(db, storeId, orderId);
}

async function getOrderRowForMutation(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
) {
  const [row] = await db
    .select()
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order not found");
  }

  return row;
}

/**
 * Soft-deletes an order. Only terminal orders without active inventory
 * reservations can be deleted; business history (line items, payments,
 * fulfillments) is retained and can still be read with `with_deleted=true`.
 */
export async function deleteOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<void> {
  const [row] = await db
    .select({ id: order.id, status: order.status })
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order not found");
  }
  if (row.status !== "canceled" && row.status !== "archived") {
    throw new CommerceError(
      "conflict",
      "Only canceled or archived orders can be deleted"
    );
  }

  const [activeReservation] = await db
    .select({ id: reservationItem.id })
    .from(reservationItem)
    .innerJoin(
      orderLineItem,
      eq(reservationItem.lineItemId, orderLineItem.id)
    )
    .where(
      and(
        eq(reservationItem.storeId, storeId),
        eq(orderLineItem.orderId, orderId),
        isNull(reservationItem.deletedAt)
      )
    )
    .limit(1);

  if (activeReservation) {
    throw new CommerceError(
      "conflict",
      "Release inventory reservations before deleting the order"
    );
  }

  await db
    .update(order)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    );
}

// ---------------------------------------------------------------------------
// checkout
// ---------------------------------------------------------------------------

async function performCheckout(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  options: CompleteCartOptions
): Promise<OrderDTO> {
  const cart = await getCartForStore(db, storeId, cartId);

  if (cart.completed_at) {
    const existing = await getOrderByCartId(db, storeId, cartId);
    if (existing) {
      return existing;
    }
    throw new CommerceError("conflict", "Cart is already completed");
  }

  if (cart.items.length === 0) {
    throw new CommerceError("invalid_data", "Cannot complete an empty cart");
  }

  if (!cart.email) {
    throw new CommerceError(
      "invalid_data",
      "Cart email is required before checkout"
    );
  }

  const requiresShipping = cart.items.some((item) => item.requires_shipping);
  if (requiresShipping && !cart.shipping_address) {
    throw new CommerceError(
      "invalid_data",
      "Cart shipping address is required before checkout"
    );
  }

  const [existingCollection] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.cartId, cartId)
      )
    )
    .limit(1);

  await assertPaymentReadyForCheckout(
    db,
    storeId,
    cart.total,
    existingCollection
  );

  const lineIdByItem = new Map<string, string>();
  for (const item of cart.items) {
    lineIdByItem.set(item.id, newId(ID_PREFIX.orderLineItem));
  }

  const reservationPlans = await planReservations(
    db,
    storeId,
    cart.items,
    lineIdByItem,
    options.actorId
  );

  const displayId = await nextDisplayId(db, storeId);
  const now = new Date();

  const orderId = newId(ID_PREFIX.order);
  const guestToken = cart.customer_id ? null : newGuestToken();

  const initialPaymentStatus = resolveInitialPaymentStatus(
    existingCollection,
    cart.total
  );

  // Align the collection with the amount actually charged. The amount is
  // never reduced below what has already been authorized or captured, and an
  // active provider session for the old amount is voided before the order
  // links the collection.
  let nextCollectionAmount: number | null = null;
  if (existingCollection) {
    const floor = Math.max(
      existingCollection.authorizedAmount,
      existingCollection.capturedAmount
    );
    nextCollectionAmount = Math.max(cart.total, floor);
    if (nextCollectionAmount !== existingCollection.amount) {
      await cancelActivePaymentSessionsForAmountChange(
        db,
        storeId,
        existingCollection,
        nextCollectionAmount,
        options
      );
    }
  }

  const shippingAddressId = cart.shipping_address
    ? newId(ID_PREFIX.orderAddress)
    : null;
  const billingAddressId = cart.billing_address
    ? newId(ID_PREFIX.orderAddress)
    : null;

  const statements: unknown[] = [
    db
      .update(cartTable)
      .set({ completedAt: now })
      .where(
        and(
          eq(cartTable.id, cartId),
          eq(cartTable.storeId, storeId),
          isNull(cartTable.completedAt)
        )
      ),
  ];

  if (shippingAddressId && cart.shipping_address) {
    statements.push(
      db.insert(orderAddress).values(
        orderAddressValues(
          shippingAddressId,
          storeId,
          cart.customer_id,
          cart.shipping_address
        )
      )
    );
  }
  if (billingAddressId && cart.billing_address) {
    statements.push(
      db.insert(orderAddress).values(
        orderAddressValues(
          billingAddressId,
          storeId,
          cart.customer_id,
          cart.billing_address
        )
      )
    );
  }

  statements.push(
    db.insert(order).values({
      id: orderId,
      storeId,
      cartId,
      displayId,
      customDisplayId: null,
      regionId: cart.region_id,
      customerId: cart.customer_id,
      salesChannelId: cart.sales_channel_id,
      version: 1,
      status: "pending",
      paymentStatus: initialPaymentStatus,
      isDraftOrder: false,
      email: cart.email.toLowerCase(),
      currencyCode: cart.currency_code,
      locale: cart.locale,
      noNotification: null,
      metadata: cart.metadata,
      guestToken,
      shippingAddressId,
      billingAddressId,
    })
  );

  if (existingCollection) {
    // Link the collection created for the cart to the new order and align its
    // amount with the amount actually charged.
    statements.push(
      db
        .update(paymentCollection)
        .set({
          orderId,
          ...(nextCollectionAmount !== null &&
          nextCollectionAmount !== existingCollection.amount
            ? { amount: nextCollectionAmount }
            : {}),
        })
        .where(
          and(
            eq(paymentCollection.id, existingCollection.id),
            eq(paymentCollection.storeId, storeId),
            isNull(paymentCollection.orderId)
          )
        )
    );
  }

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.created",
      aggregateType: "order",
      aggregateId: orderId,
      payload: {
        order_id: orderId,
        cart_id: cartId,
        display_id: displayId,
        total: cart.total,
        currency_code: cart.currency_code,
      },
    })
  );

  if (cart.promotions.length > 0) {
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
    const promotionById = new Map(
      promotionRows.map((row) => [row.id, row])
    );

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
  }

  for (const item of cart.items) {
    const lineId = lineIdByItem.get(item.id)!;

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
        unitPrice: item.unit_price,
        compareAtUnitPrice: item.compare_at_unit_price,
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
          promotionId: adjustment.promotion_id,
          amount: adjustment.amount,
          isTaxInclusive: adjustment.is_tax_inclusive,
          description: adjustment.description,
          providerId: adjustment.provider_id,
        })
      );
    }
    for (const taxLine of item.tax_lines) {
      statements.push(
        db.insert(orderLineItemTaxLine).values({
          id: newId(ID_PREFIX.orderLineItemTaxLine),
          storeId,
          orderId,
          itemId: lineId,
          description: taxLine.description,
          code: taxLine.code,
          rate: taxLine.rate,
          providerId: taxLine.provider_id,
          taxRateId: taxLine.tax_rate_id,
        })
      );
    }
  }

  const totals: OrderTotalsDTO = {
    item_total: cart.item_total,
    item_subtotal: cart.item_subtotal,
    item_tax_total: cart.item_tax_total,
    original_item_total: cart.original_item_total,
    original_item_subtotal: cart.original_item_subtotal,
    original_item_tax_total: cart.original_item_tax_total,
    shipping_total: cart.shipping_total,
    shipping_subtotal: cart.shipping_subtotal,
    shipping_tax_total: cart.shipping_tax_total,
    original_shipping_total: cart.original_shipping_total,
    original_shipping_subtotal: cart.original_shipping_subtotal,
    original_shipping_tax_total: cart.original_shipping_tax_total,
    discount_total: cart.discount_total,
    discount_tax_total: cart.discount_tax_total,
    gift_card_total: cart.gift_card_total,
    gift_card_tax_total: cart.gift_card_tax_total,
    total: cart.total,
    subtotal: cart.subtotal,
    tax_total: cart.tax_total,
  };

  statements.push(
    db.insert(orderSummary).values({
      id: newId(ID_PREFIX.orderSummary),
      storeId,
      orderId,
      version: 1,
      totals: totals as unknown as Record<string, unknown>,
    })
  );

  for (const method of cart.shipping_methods) {
    const methodId = newId(ID_PREFIX.orderShippingMethod);

    statements.push(
      db.insert(orderShippingMethod).values(
        orderShippingMethodValues(
          methodId,
          orderId,
          storeId,
          method
        )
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
          promotionId: adjustment.promotion_id,
          amount: adjustment.amount,
          isTaxInclusive: adjustment.is_tax_inclusive,
          description: adjustment.description,
          providerId: adjustment.provider_id,
        })
      );
    }
    for (const taxLine of method.tax_lines) {
      statements.push(
        db.insert(orderShippingMethodTaxLine).values({
          id: newId(ID_PREFIX.orderShippingMethodTaxLine),
          storeId,
          orderId,
          shippingMethodId: methodId,
          description: taxLine.description,
          code: taxLine.code,
          rate: taxLine.rate,
          providerId: taxLine.provider_id,
          taxRateId: taxLine.tax_rate_id,
        })
      );
    }
  }

  for (const plan of reservationPlans) {
    statements.push(
      db.insert(reservationItem).values({
        id: plan.id,
        storeId,
        inventoryItemId: plan.inventoryItemId,
        lineItemId: plan.lineItemId,
        locationId: plan.locationId,
        quantity: plan.quantity,
        allowBackorder: plan.allowBackorder,
        description: `Reservation for order ${orderId}`,
        createdBy: options.actorId ?? null,
      })
    );
  }

  try {
    // D1 batch() is atomic: cart completion, order rows and reservations
    // either all commit or all roll back.
    await db.batch(statements as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const existing = await getOrderByCartId(db, storeId, cartId);
      if (existing) {
        return existing;
      }
      throw new CommerceError(
        "duplicate_error",
        "An order already exists for this cart"
      );
    }
    if (errorMatchesConstraint(error, "insufficient_stock")) {
      throw new CommerceError("conflict", "Insufficient stock");
    }
    throw error;
  }

  const dto = await getOrderById(db, storeId, orderId);
  return guestToken ? { ...dto, guest_token: guestToken } : dto;
}

function newGuestToken(): string {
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
async function assertPaymentReadyForCheckout(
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

function resolveInitialPaymentStatus(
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

interface OrderInventoryAllocation {
  item_id: string;
  inventory_item_id: string;
  location_id: string;
  quantity: number;
  allow_backorder?: boolean;
}

function readOrderAllocations(
  data: Record<string, unknown> | null
): OrderInventoryAllocation[] {
  if (!data || !Array.isArray(data.inventory_allocations)) {
    return [];
  }
  return (data.inventory_allocations as unknown[]).filter(
    (entry): entry is OrderInventoryAllocation =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as OrderInventoryAllocation).item_id === "string" &&
      typeof (entry as OrderInventoryAllocation).inventory_item_id ===
        "string" &&
      typeof (entry as OrderInventoryAllocation).location_id === "string" &&
      typeof (entry as OrderInventoryAllocation).quantity === "number"
  );
}

interface ReservationPlan {
  id: string;
  inventoryItemId: string;
  lineItemId: string;
  locationId: string;
  quantity: number;
  allowBackorder: boolean;
}

async function planReservations(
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

async function nextDisplayId(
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
async function getOrderByCartId(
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

// ---------------------------------------------------------------------------
// loaders
// ---------------------------------------------------------------------------

async function loadOrderDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: OrderRow[]
): Promise<OrderDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const orderIds = rows.map((row) => row.id);

  const [lineRows, methodRows, summaryRows, orderItemRows] =
    await Promise.all([
      inChunks(orderIds, (part) =>
        db
          .select()
          .from(orderLineItem)
          .where(inArray(orderLineItem.orderId, part))
          .orderBy(asc(orderLineItem.createdAt))
      ),
      inChunks(orderIds, (part) =>
        db
          .select()
          .from(orderShippingMethod)
          .where(inArray(orderShippingMethod.orderId, part))
      ),
      inChunks(orderIds, (part) =>
        db
          .select()
          .from(orderSummary)
          .where(inArray(orderSummary.orderId, part))
      ),
      inChunks(orderIds, (part) =>
        db.select().from(orderItem).where(inArray(orderItem.orderId, part))
      ),
    ]);

  const lineIds = lineRows.map((line) => line.id);
  const methodIds = methodRows.map((method) => method.id);
  const addressIds = Array.from(
    new Set(
      rows
        .flatMap((row) => [row.shippingAddressId, row.billingAddressId])
        .filter((id): id is string => Boolean(id))
    )
  );

  const [
    lineAdjustments,
    lineTaxLines,
    methodAdjustments,
    methodTaxLines,
    addressRows,
  ] = await Promise.all([
    lineIds.length > 0
      ? inChunks(lineIds, (part) =>
          db
            .select()
            .from(orderLineItemAdjustment)
            .where(inArray(orderLineItemAdjustment.itemId, part))
        )
      : Promise.resolve([]),
    lineIds.length > 0
      ? inChunks(lineIds, (part) =>
          db
            .select()
            .from(orderLineItemTaxLine)
            .where(inArray(orderLineItemTaxLine.itemId, part))
        )
      : Promise.resolve([]),
    methodIds.length > 0
      ? inChunks(methodIds, (part) =>
          db
            .select()
            .from(orderShippingMethodAdjustment)
            .where(
              inArray(
                orderShippingMethodAdjustment.shippingMethodId,
                part
              )
            )
        )
      : Promise.resolve([]),
    methodIds.length > 0
      ? inChunks(methodIds, (part) =>
          db
            .select()
            .from(orderShippingMethodTaxLine)
            .where(
              inArray(
                orderShippingMethodTaxLine.shippingMethodId,
                part
              )
            )
        )
      : Promise.resolve([]),
    addressIds.length > 0
      ? inChunks(addressIds, (part) =>
          db
            .select()
            .from(orderAddress)
            .where(inArray(orderAddress.id, part))
        )
      : Promise.resolve([]),
  ]);

  const addressById = new Map(addressRows.map((row) => [row.id, row]));
  const latestOrderItem = new Map<string, (typeof orderItemRows)[number]>();
  for (const item of orderItemRows) {
    const key = `${item.orderId}:${item.itemId}`;
    const current = latestOrderItem.get(key);
    if (!current || item.version > current.version) {
      latestOrderItem.set(key, item);
    }
  }

  const latestSummary = new Map<string, OrderSummaryRow>();
  for (const summary of summaryRows) {
    const current = latestSummary.get(summary.orderId);
    if (!current || summary.version > current.version) {
      latestSummary.set(summary.orderId, summary);
    }
  }

  return rows.map((row) => {
    const orderLines = lineRows.filter((line) => line.orderId === row.id);
    const orderMethods = methodRows.filter(
      (method) => method.orderId === row.id
    );

    const items = orderLines.map((line) => {
      const adjustments = lineAdjustments.filter(
        (adjustment) => adjustment.itemId === line.id
      );
      const taxLines = lineTaxLines.filter(
        (taxLine) => taxLine.itemId === line.id
      );
      const orderItemRow = latestOrderItem.get(`${row.id}:${line.id}`);
      return toOrderLineItemDTO(
        line,
        orderItemRow?.version ?? 1,
        computeAmountTotals({
          unitAmount: line.unitPrice,
          quantity: line.quantity,
          isTaxInclusive: line.isTaxInclusive,
          adjustments,
          taxLines,
        }),
        adjustments,
        taxLines,
        orderItemRow ?? {}
      );
    });

    const shippingMethods = orderMethods.map((method) => {
      const adjustments = methodAdjustments.filter(
        (adjustment) => adjustment.shippingMethodId === method.id
      );
      const taxLines = methodTaxLines.filter(
        (taxLine) => taxLine.shippingMethodId === method.id
      );
      return toOrderShippingMethodDTO(
        method,
        computeAmountTotals({
          unitAmount: method.amount,
          quantity: 1,
          isTaxInclusive: method.isTaxInclusive,
          adjustments,
          taxLines,
        }),
        adjustments,
        taxLines
      );
    });

    const summaryRow = latestSummary.get(row.id) ?? null;
    const totals = summaryRow
      ? (summaryRow.totals as unknown as OrderTotalsDTO)
      : computeAggregateTotals(items, shippingMethods);

    return toOrderDTO(
      row,
      items,
      shippingMethods,
      summaryRow ? toOrderSummaryDTO(summaryRow, totals) : null,
      totals,
      row.shippingAddressId
        ? addressById.get(row.shippingAddressId) ?? null
        : null,
      row.billingAddressId ? addressById.get(row.billingAddressId) ?? null : null
    );
  });
}

async function findIdempotency(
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

function orderAddressValues(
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

function orderLineItemValues(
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

function orderShippingMethodValues(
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

