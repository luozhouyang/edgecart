import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { inChunks } from "../common/chunks";
import { CommerceError } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import { computeAmountTotals, type LineTotals } from "../common/totals";
import {
  expectObject,
  optionalMetadata,
  optionalNumber,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import type { OrderTotalsDTO } from "../dto/order";
import {
  toOrderChangeDTO,
  toOrderClaimDTO,
  toOrderExchangeDTO,
  toOrderReturnDTO,
  type OrderChangeActionRow,
  type OrderChangeDTO,
  type OrderChangeRow,
  type OrderClaimDTO,
  type OrderExchangeDTO,
  type OrderExchangeRow,
  type OrderReturnDTO,
} from "../dto/order-change";
import {
  product,
  productOptionValue,
  productVariant,
  productVariantOption,
} from "../schema/catalog";
import {
  order,
  orderAddress,
  orderItem,
  orderLineItem,
  orderLineItemTaxLine,
  orderSummary,
} from "../schema/order";
import {
  orderChange,
  orderChangeAction,
  orderClaim,
  orderClaimItem,
  orderExchange,
  orderExchangeItem,
  orderReturn,
  orderReturnItem,
  type ClaimType,
  type ExchangeItemType,
  type ReturnStatus,
} from "../schema/order-change";
import { fulfillment } from "../schema/fulfillment";
import { payment, paymentCollection } from "../schema/payment";
import {
  inventoryItem,
  inventoryLevel,
  productVariantInventoryItem,
  reservationItem,
} from "../schema/inventory";
import { getCustomerGroupIdsForCustomer } from "./customer-group";
import { buildOutboxEventStatement } from "./observability";
import { refundPaymentForStore } from "./payment";
import type { PaymentProviderOptions } from "./payment-provider";
import { resolvePriceForVariant } from "./pricing";
import { calculateCartTaxLinesForStore } from "./tax";

interface ChangeItemInput {
  id: string;
  quantity: number;
  reason?: string;
  note?: string;
}

interface AdditionalItemInput {
  variantId: string;
  quantity: number;
}

interface InventoryAllocation {
  item_id: string;
  inventory_item_id: string;
  location_id: string;
  /** Component units consumed by the fulfillment. */
  quantity: number;
  required_quantity?: number;
}

interface LineComponentRequirements {
  managesInventory: boolean;
  components: Map<string, number>;
}

// ---------------------------------------------------------------------------
// returns
// ---------------------------------------------------------------------------

export async function createReturnForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  body: unknown,
  actorId?: string
): Promise<OrderReturnDTO> {
  const orderRow = await getOrderRow(db, storeId, orderId);
  if (orderRow.status === "canceled") {
    throw new CommerceError("conflict", "Order is canceled");
  }

  const input = parseChangeItemsInput(body, "items");
  const items = await validateReturnableItems(
    db,
    storeId,
    orderRow.id,
    input
  );

  const returnId = newId(ID_PREFIX.orderReturn);
  const changeId = newId(ID_PREFIX.orderChange);
  const now = new Date();
  const statements: unknown[] = [
    db.insert(orderChange).values({
      id: changeId,
      storeId,
      orderId,
      type: "return",
      status: "requested",
      version: orderRow.version + 1,
      requestedBy: actorId ?? null,
      requestedAt: now,
      metadata: metadataOf(input.body),
    }),
    db.insert(orderReturn).values({
      id: returnId,
      storeId,
      orderId,
      orderChangeId: changeId,
      status: "requested",
      metadata: metadataOf(input.body),
    }),
  ];

  for (const item of items) {
    const itemId = newId(ID_PREFIX.orderReturnItem);
    statements.push(
      db.insert(orderReturnItem).values({
        id: itemId,
        storeId,
        returnId,
        itemId: item.id,
        quantity: item.quantity,
        reason: item.reason ?? null,
        note: item.note ?? null,
      }),
      db.insert(orderChangeAction).values({
        id: newId(ID_PREFIX.orderChangeAction),
        storeId,
        orderChangeId: changeId,
        orderId,
        action: "RETURN_ITEM",
        reference: "order_return",
        referenceId: returnId,
        details: {
          return_item_id: itemId,
          item_id: item.id,
          quantity: item.quantity,
        },
      })
    );
  }

  await db.batch(statements as never);

  return await getReturnForStore(db, storeId, returnId);
}

export async function listReturnsForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderReturnDTO[]> {
  await getOrderRow(db, storeId, orderId);
  const rows = await db
    .select()
    .from(orderReturn)
    .where(
      and(
        eq(orderReturn.storeId, storeId),
        eq(orderReturn.orderId, orderId)
      )
    )
    .orderBy(asc(orderReturn.createdAt));

  if (rows.length === 0) {
    return [];
  }

  const items = await inChunks(
    rows.map((row) => row.id),
    (part) =>
      db
        .select()
        .from(orderReturnItem)
        .where(
          and(
            eq(orderReturnItem.storeId, storeId),
            inArray(orderReturnItem.returnId, part)
          )
        )
  );

  return rows.map((row) =>
    toOrderReturnDTO(
      row,
      items.filter((item) => item.returnId === row.id)
    )
  );
}

export async function getReturnForStore(
  db: CommerceDatabase,
  storeId: string,
  returnId: string
): Promise<OrderReturnDTO> {
  const row = await getReturnRow(db, storeId, returnId);
  const items = await db
    .select()
    .from(orderReturnItem)
    .where(
      and(
        eq(orderReturnItem.storeId, storeId),
        eq(orderReturnItem.returnId, returnId)
      )
    );

  return toOrderReturnDTO(row, items);
}

export async function receiveReturnForStore(
  db: CommerceDatabase,
  storeId: string,
  returnId: string,
  body: unknown
): Promise<OrderReturnDTO> {
  const returnRow = await getReturnRow(db, storeId, returnId);
  if (returnRow.status === "canceled") {
    throw new CommerceError("conflict", "Return is canceled");
  }
  await assertChangeConfirmed(db, storeId, returnRow.orderChangeId);

  const input = parseReceiveInput(body);
  const returnItems = await db
    .select()
    .from(orderReturnItem)
    .where(
      and(
        eq(orderReturnItem.storeId, storeId),
        eq(orderReturnItem.returnId, returnId)
      )
    );
  const itemById = new Map(returnItems.map((item) => [item.id, item]));

  for (const received of input) {
    const item = itemById.get(received.id);
    if (!item) {
      throw new CommerceError(
        "not_found",
        `Return item not found: ${received.id}`
      );
    }
    const remaining = item.quantity - item.receivedQuantity;
    if (received.quantity > remaining) {
      throw new CommerceError(
        "invalid_data",
        `quantity exceeds remaining ${remaining} for ${received.id}`
      );
    }
  }

  const [latestOrderItems, priorReceived, allocations, requirements] =
    await Promise.all([
      loadLatestOrderItems(db, storeId, returnRow.orderId),
      loadReceivedByLine(db, storeId, returnRow.orderId),
      loadAllocationsByLine(db, storeId, returnRow.orderId),
      loadComponentRequirements(db, storeId, returnRow.orderId),
    ]);

  const statements: unknown[] = [];
  const now = new Date();
  let allReceived = true;
  let anyReceived = false;

  for (const item of returnItems) {
    const received = input.find((entry) => entry.id === item.id);
    const quantity = received?.quantity ?? 0;
    const damaged = received?.damagedQuantity ?? 0;
    const nextReceived = item.receivedQuantity + quantity;
    if (nextReceived > 0) {
      anyReceived = true;
    }
    if (nextReceived < item.quantity) {
      allReceived = false;
    }

    if (quantity > 0 || damaged > 0) {
      // Relative increments are safe under concurrent receipts; the receipt
      // cap trigger rejects any cumulative overflow.
      statements.push(
        db
          .update(orderReturnItem)
          .set({
            receivedQuantity: sql`${orderReturnItem.receivedQuantity} + ${quantity}`,
            damagedQuantity: sql`${orderReturnItem.damagedQuantity} + ${damaged}`,
          })
          .where(eq(orderReturnItem.id, item.id))
      );
    }

    if (quantity > 0) {
      const orderItemRow = latestOrderItems.get(item.itemId);
      if (orderItemRow) {
        statements.push(
          db
            .update(orderItem)
            .set({
              returnReceivedQuantity: sql`${orderItem.returnReceivedQuantity} + ${quantity}`,
            })
            .where(eq(orderItem.id, orderItemRow.id))
        );
      }

      enqueueRestock(
        db,
        statements,
        storeId,
        item.itemId,
        quantity,
        damaged,
        priorReceived.get(item.itemId) ?? 0,
        allocations,
        requirements
      );
    }
  }

  const status =
    allReceived && anyReceived
      ? "received"
      : anyReceived
        ? "partially_received"
        : returnRow.status;

  statements.push(
    db
      .update(orderReturn)
      .set({
        status,
        ...(status === "received" && !returnRow.receivedAt
          ? { receivedAt: now }
          : {}),
      })
      .where(
        and(
          eq(orderReturn.id, returnId),
          eq(orderReturn.storeId, storeId)
        )
      )
  );
  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "return.received",
      aggregateType: "return",
      aggregateId: returnId,
      payload: {
        return_id: returnId,
        order_id: returnRow.orderId,
        status,
        items: input,
      },
    })
  );

  await db.batch(statements as never);

  await refreshReturnStatus(db, storeId, returnId);

  return await getReturnForStore(db, storeId, returnId);
}

export async function refundReturnForStore(
  db: CommerceDatabase,
  storeId: string,
  returnId: string,
  body: unknown,
  options: PaymentProviderOptions = {}
): Promise<OrderReturnDTO> {
  const returnRow = await getReturnRow(db, storeId, returnId);
  if (returnRow.status === "canceled") {
    throw new CommerceError("conflict", "Return is canceled");
  }
  if (returnRow.status === "requested") {
    throw new CommerceError(
      "conflict",
      "Return must be received before refunding"
    );
  }

  const items = await db
    .select()
    .from(orderReturnItem)
    .where(
      and(
        eq(orderReturnItem.storeId, storeId),
        eq(orderReturnItem.returnId, returnId)
      )
    );
  const lines = await loadOrderLinesByIds(
    db,
    storeId,
    items.map((item) => item.itemId)
  );
  const maxRefundable = items.reduce((sum, item) => {
    const line = lines.get(item.itemId);
    return sum + (line?.unitPrice ?? 0) * item.receivedQuantity;
  }, 0);

  const amount = parseRefundAmount(
    body,
    maxRefundable,
    returnRow.refundAmount
  );
  const paymentId = parseRefundPaymentId(body);
  // A return refund is idempotent by return id; additional partial refunds
  // on the same return must pass an explicit key.
  const idempotencyKey =
    parseRefundIdempotencyKey(body) ?? `return:${returnId}`;
  const metadata = {
    ...(optionalMetadata(expectObject(body)) ?? {}),
    return_id: returnId,
  };

  if (paymentId) {
    await assertPaymentBelongsToOrder(
      db,
      storeId,
      paymentId,
      returnRow.orderId
    );
    const refundedAt = new Date();
    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      {
        amount,
        idempotency_key: idempotencyKey,
        metadata,
      },
      {
        ...options,
        extraStatements: (context) => [
          db
            .update(orderReturn)
            .set({
              refundAmount: sql`${orderReturn.refundAmount} + ${context.amount}`,
              refundedAt,
            })
            .where(
              and(
                eq(orderReturn.id, returnId),
                eq(orderReturn.storeId, storeId)
              )
            ),
        ],
      }
    );
    return await getReturnForStore(db, storeId, returnId);
  }

  await db
    .update(orderReturn)
    .set({
      refundAmount: sql`${orderReturn.refundAmount} + ${amount}`,
      manualRefundAmount: sql`${orderReturn.manualRefundAmount} + ${amount}`,
      refundedAt: new Date(),
    })
    .where(
      and(eq(orderReturn.id, returnId), eq(orderReturn.storeId, storeId))
    );

  return await getReturnForStore(db, storeId, returnId);
}

export async function cancelReturnForStore(
  db: CommerceDatabase,
  storeId: string,
  returnId: string,
  actorId?: string
): Promise<OrderReturnDTO> {
  const returnRow = await getReturnRow(db, storeId, returnId);
  if (returnRow.status === "canceled") {
    throw new CommerceError("conflict", "Return is already canceled");
  }

  const items = await db
    .select()
    .from(orderReturnItem)
    .where(
      and(
        eq(orderReturnItem.storeId, storeId),
        eq(orderReturnItem.returnId, returnId)
      )
    );

  if (items.some((item) => item.receivedQuantity > 0)) {
    throw new CommerceError(
      "conflict",
      "Return cannot be canceled after receiving items"
    );
  }

  const changeRow = returnRow.orderChangeId
    ? await getChangeRow(db, storeId, returnRow.orderChangeId)
    : null;
  const statements: unknown[] = [];
  const now = new Date();

  if (changeRow && changeRow.status === "confirmed") {
    statements.push(
      ...(await buildRequestedRevertStatements(
        db,
        storeId,
        returnRow.orderId,
        changeRow,
        items.map((item) => ({
          id: item.itemId,
          quantity: item.quantity,
        }))
      ))
    );
  } else if (changeRow && changeRow.status === "requested") {
    statements.push(
      db
        .update(orderChange)
        .set({
          status: "canceled",
          canceledBy: actorId ?? null,
          canceledAt: now,
        })
        .where(eq(orderChange.id, changeRow.id))
    );
  }

  statements.push(
    db
      .update(orderReturn)
      .set({ status: "canceled", canceledAt: now })
      .where(eq(orderReturn.id, returnId)),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "return.canceled",
      aggregateType: "return",
      aggregateId: returnId,
      payload: { return_id: returnId, order_id: returnRow.orderId },
    })
  );

  await db.batch(statements as never);

  return await getReturnForStore(db, storeId, returnId);
}

// ---------------------------------------------------------------------------
// claims
// ---------------------------------------------------------------------------

export async function createClaimForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  body: unknown,
  actorId?: string
): Promise<OrderClaimDTO> {
  const orderRow = await getOrderRow(db, storeId, orderId);
  if (orderRow.status === "canceled") {
    throw new CommerceError("conflict", "Order is canceled");
  }

  const input = parseChangeItemsInput(body, "items");
  const items = await validateReturnableItems(
    db,
    storeId,
    orderRow.id,
    input
  );
  const type =
    optionalString(input.body, "type", { maxLength: 20 }) === "replace"
      ? "replace"
      : "refund";

  const claimId = newId(ID_PREFIX.orderClaim);
  const changeId = newId(ID_PREFIX.orderChange);
  const now = new Date();
  const statements: unknown[] = [
    db.insert(orderChange).values({
      id: changeId,
      storeId,
      orderId,
      type: "claim",
      status: "requested",
      version: orderRow.version + 1,
      requestedBy: actorId ?? null,
      requestedAt: now,
      metadata: metadataOf(input.body),
    }),
    db.insert(orderClaim).values({
      id: claimId,
      storeId,
      orderId,
      orderChangeId: changeId,
      type: type as ClaimType,
      status: "requested",
      metadata: metadataOf(input.body),
    }),
  ];

  for (const item of items) {
    const itemId = newId(ID_PREFIX.orderClaimItem);
    statements.push(
      db.insert(orderClaimItem).values({
        id: itemId,
        storeId,
        claimId,
        itemId: item.id,
        quantity: item.quantity,
        reason: item.reason ?? null,
        note: item.note ?? null,
      }),
      db.insert(orderChangeAction).values({
        id: newId(ID_PREFIX.orderChangeAction),
        storeId,
        orderChangeId: changeId,
        orderId,
        action: "CLAIM_ITEM",
        reference: "order_claim",
        referenceId: claimId,
        details: {
          claim_item_id: itemId,
          item_id: item.id,
          quantity: item.quantity,
        },
      })
    );
  }

  await db.batch(statements as never);

  return await getClaimForStore(db, storeId, claimId);
}

export async function listClaimsForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderClaimDTO[]> {
  await getOrderRow(db, storeId, orderId);
  const rows = await db
    .select()
    .from(orderClaim)
    .where(
      and(eq(orderClaim.storeId, storeId), eq(orderClaim.orderId, orderId))
    )
    .orderBy(asc(orderClaim.createdAt));

  if (rows.length === 0) {
    return [];
  }

  const items = await inChunks(
    rows.map((row) => row.id),
    (part) =>
      db
        .select()
        .from(orderClaimItem)
        .where(
          and(
            eq(orderClaimItem.storeId, storeId),
            inArray(orderClaimItem.claimId, part)
          )
        )
  );

  return rows.map((row) =>
    toOrderClaimDTO(
      row,
      items.filter((item) => item.claimId === row.id)
    )
  );
}

export async function getClaimForStore(
  db: CommerceDatabase,
  storeId: string,
  claimId: string
): Promise<OrderClaimDTO> {
  const [row] = await db
    .select()
    .from(orderClaim)
    .where(
      and(eq(orderClaim.id, claimId), eq(orderClaim.storeId, storeId))
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Claim not found");
  }

  const items = await db
    .select()
    .from(orderClaimItem)
    .where(
      and(
        eq(orderClaimItem.storeId, storeId),
        eq(orderClaimItem.claimId, claimId)
      )
    );

  return toOrderClaimDTO(row, items);
}

export async function receiveClaimForStore(
  db: CommerceDatabase,
  storeId: string,
  claimId: string,
  body: unknown
): Promise<OrderClaimDTO> {
  const [claimRow] = await db
    .select()
    .from(orderClaim)
    .where(
      and(eq(orderClaim.id, claimId), eq(orderClaim.storeId, storeId))
    )
    .limit(1);

  if (!claimRow) {
    throw new CommerceError("not_found", "Claim not found");
  }
  if (claimRow.status === "canceled") {
    throw new CommerceError("conflict", "Claim is canceled");
  }
  await assertChangeConfirmed(db, storeId, claimRow.orderChangeId);

  const input = parseReceiveInput(body);
  const claimItems = await db
    .select()
    .from(orderClaimItem)
    .where(
      and(
        eq(orderClaimItem.storeId, storeId),
        eq(orderClaimItem.claimId, claimId)
      )
    );
  const itemById = new Map(claimItems.map((item) => [item.id, item]));

  for (const received of input) {
    const item = itemById.get(received.id);
    if (!item) {
      throw new CommerceError(
        "not_found",
        `Claim item not found: ${received.id}`
      );
    }
    const remaining = item.quantity - item.receivedQuantity;
    if (received.quantity > remaining) {
      throw new CommerceError(
        "invalid_data",
        `quantity exceeds remaining ${remaining} for ${received.id}`
      );
    }
  }

  const context = await loadReceiveContext(db, storeId, claimRow.orderId);
  const statements: unknown[] = [];
  let allReceived = true;
  let anyReceived = false;

  for (const item of claimItems) {
    const received = input.find((entry) => entry.id === item.id);
    const quantity = received?.quantity ?? 0;
    const damaged = received?.damagedQuantity ?? 0;
    const nextReceived = item.receivedQuantity + quantity;
    anyReceived ||= nextReceived > 0;
    allReceived &&= nextReceived >= item.quantity;

    if (quantity > 0 || damaged > 0) {
      statements.push(
        db
          .update(orderClaimItem)
          .set({
            receivedQuantity: sql`${orderClaimItem.receivedQuantity} + ${quantity}`,
            damagedQuantity: sql`${orderClaimItem.damagedQuantity} + ${damaged}`,
          })
          .where(eq(orderClaimItem.id, item.id))
      );
    }

    enqueueReceivedUnitStatements(
      db,
      statements,
      storeId,
      context,
      item.itemId,
      quantity,
      damaged
    );
  }

  const status: ReturnStatus =
    allReceived && anyReceived
      ? "received"
      : anyReceived
        ? "partially_received"
        : claimRow.status;

  statements.push(
    db
      .update(orderClaim)
      .set({
        status,
        ...(status === "received" && !claimRow.receivedAt
          ? { receivedAt: new Date() }
          : {}),
      })
      .where(
        and(eq(orderClaim.id, claimId), eq(orderClaim.storeId, storeId))
      ),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "claim.received",
      aggregateType: "claim",
      aggregateId: claimId,
      payload: {
        claim_id: claimId,
        order_id: claimRow.orderId,
        status,
        items: input,
      },
    })
  );

  await db.batch(statements as never);

  return await getClaimForStore(db, storeId, claimId);
}

export async function refundClaimForStore(
  db: CommerceDatabase,
  storeId: string,
  claimId: string,
  body: unknown,
  options: PaymentProviderOptions = {}
): Promise<OrderClaimDTO> {
  const [claimRow] = await db
    .select()
    .from(orderClaim)
    .where(
      and(eq(orderClaim.id, claimId), eq(orderClaim.storeId, storeId))
    )
    .limit(1);

  if (!claimRow) {
    throw new CommerceError("not_found", "Claim not found");
  }
  if (claimRow.status === "canceled") {
    throw new CommerceError("conflict", "Claim is canceled");
  }
  if (claimRow.status === "requested") {
    throw new CommerceError(
      "conflict",
      "Claim must be received before refunding"
    );
  }

  const items = await db
    .select()
    .from(orderClaimItem)
    .where(
      and(
        eq(orderClaimItem.storeId, storeId),
        eq(orderClaimItem.claimId, claimId)
      )
    );
  const lines = await loadOrderLinesByIds(
    db,
    storeId,
    items.map((item) => item.itemId)
  );
  const maxRefundable = items.reduce((sum, item) => {
    const line = lines.get(item.itemId);
    return sum + (line?.unitPrice ?? 0) * item.receivedQuantity;
  }, 0);

  const amount = parseRefundAmount(body, maxRefundable, claimRow.refundAmount);
  const paymentId = parseRefundPaymentId(body);
  const idempotencyKey =
    parseRefundIdempotencyKey(body) ?? `claim:${claimId}`;
  const metadata = {
    ...(optionalMetadata(expectObject(body)) ?? {}),
    claim_id: claimId,
  };

  if (paymentId) {
    await assertPaymentBelongsToOrder(
      db,
      storeId,
      paymentId,
      claimRow.orderId
    );
    const refundedAt = new Date();
    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      {
        amount,
        idempotency_key: idempotencyKey,
        metadata,
      },
      {
        ...options,
        extraStatements: (context) => [
          db
            .update(orderClaim)
            .set({
              refundAmount: sql`${orderClaim.refundAmount} + ${context.amount}`,
              refundedAt,
            })
            .where(
              and(
                eq(orderClaim.id, claimId),
                eq(orderClaim.storeId, storeId)
              )
            ),
        ],
      }
    );
    return await getClaimForStore(db, storeId, claimId);
  }

  await db
    .update(orderClaim)
    .set({
      refundAmount: sql`${orderClaim.refundAmount} + ${amount}`,
      manualRefundAmount: sql`${orderClaim.manualRefundAmount} + ${amount}`,
      refundedAt: new Date(),
    })
    .where(
      and(eq(orderClaim.id, claimId), eq(orderClaim.storeId, storeId))
    );

  return await getClaimForStore(db, storeId, claimId);
}

// ---------------------------------------------------------------------------
// exchanges
// ---------------------------------------------------------------------------

export async function createExchangeForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  body: unknown,
  actorId?: string
): Promise<OrderExchangeDTO> {
  const orderRow = await getOrderRow(db, storeId, orderId);
  if (orderRow.status === "canceled") {
    throw new CommerceError("conflict", "Order is canceled");
  }

  const raw = expectObject(body);
  const returnItems = await validateReturnableItems(
    db,
    storeId,
    orderRow.id,
    parseChangeItemsInput(body, "return_items")
  );
  const additionalItems = parseAdditionalItems(raw);

  if (returnItems.length === 0 && additionalItems.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "return_items or additional_items is required"
    );
  }

  const exchangeId = newId(ID_PREFIX.orderExchange);
  const changeId = newId(ID_PREFIX.orderChange);
  const now = new Date();
  const statements: unknown[] = [
    db.insert(orderChange).values({
      id: changeId,
      storeId,
      orderId,
      type: "exchange",
      status: "requested",
      version: orderRow.version + 1,
      requestedBy: actorId ?? null,
      requestedAt: now,
      metadata: metadataOf(raw),
    }),
    db.insert(orderExchange).values({
      id: exchangeId,
      storeId,
      orderId,
      orderChangeId: changeId,
      status: "requested",
      metadata: metadataOf(raw),
    }),
  ];

  for (const item of returnItems) {
    statements.push(
      db.insert(orderExchangeItem).values({
        id: newId(ID_PREFIX.orderExchangeItem),
        storeId,
        exchangeId,
        type: "return" as ExchangeItemType,
        itemId: item.id,
        quantity: item.quantity,
      }),
      db.insert(orderChangeAction).values({
        id: newId(ID_PREFIX.orderChangeAction),
        storeId,
        orderChangeId: changeId,
        orderId,
        action: "EXCHANGE_RETURN_ITEM",
        reference: "order_exchange",
        referenceId: exchangeId,
        details: { item_id: item.id, quantity: item.quantity },
      })
    );
  }

  for (const item of additionalItems) {
    statements.push(
      db.insert(orderExchangeItem).values({
        id: newId(ID_PREFIX.orderExchangeItem),
        storeId,
        exchangeId,
        type: "add" as ExchangeItemType,
        variantId: item.variantId,
        quantity: item.quantity,
      })
    );
  }

  await db.batch(statements as never);

  return await getExchangeForStore(db, storeId, exchangeId);
}

export async function listExchangesForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderExchangeDTO[]> {
  await getOrderRow(db, storeId, orderId);
  const rows = await db
    .select()
    .from(orderExchange)
    .where(
      and(
        eq(orderExchange.storeId, storeId),
        eq(orderExchange.orderId, orderId)
      )
    )
    .orderBy(asc(orderExchange.createdAt));

  if (rows.length === 0) {
    return [];
  }

  const items = await inChunks(
    rows.map((row) => row.id),
    (part) =>
      db
        .select()
        .from(orderExchangeItem)
        .where(
          and(
            eq(orderExchangeItem.storeId, storeId),
            inArray(orderExchangeItem.exchangeId, part)
          )
        )
  );

  return rows.map((row) =>
    toOrderExchangeDTO(
      row,
      items.filter((item) => item.exchangeId === row.id)
    )
  );
}

export async function getExchangeForStore(
  db: CommerceDatabase,
  storeId: string,
  exchangeId: string
): Promise<OrderExchangeDTO> {
  const [row] = await db
    .select()
    .from(orderExchange)
    .where(
      and(
        eq(orderExchange.id, exchangeId),
        eq(orderExchange.storeId, storeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Exchange not found");
  }

  const items = await db
    .select()
    .from(orderExchangeItem)
    .where(
      and(
        eq(orderExchangeItem.storeId, storeId),
        eq(orderExchangeItem.exchangeId, exchangeId)
      )
    );

  return toOrderExchangeDTO(row, items);
}

export async function receiveExchangeForStore(
  db: CommerceDatabase,
  storeId: string,
  exchangeId: string,
  body: unknown
): Promise<OrderExchangeDTO> {
  const [exchangeRow] = await db
    .select()
    .from(orderExchange)
    .where(
      and(
        eq(orderExchange.id, exchangeId),
        eq(orderExchange.storeId, storeId)
      )
    )
    .limit(1);

  if (!exchangeRow) {
    throw new CommerceError("not_found", "Exchange not found");
  }
  if (exchangeRow.status === "canceled") {
    throw new CommerceError("conflict", "Exchange is canceled");
  }
  await assertChangeConfirmed(db, storeId, exchangeRow.orderChangeId);

  const input = parseReceiveInput(body);
  const exchangeItems = await db
    .select()
    .from(orderExchangeItem)
    .where(
      and(
        eq(orderExchangeItem.storeId, storeId),
        eq(orderExchangeItem.exchangeId, exchangeId),
        eq(orderExchangeItem.type, "return")
      )
    );
  const itemById = new Map(exchangeItems.map((item) => [item.id, item]));

  for (const received of input) {
    const item = itemById.get(received.id);
    if (!item) {
      throw new CommerceError(
        "not_found",
        `Exchange return item not found: ${received.id}`
      );
    }
    const remaining = item.quantity - item.receivedQuantity;
    if (received.quantity > remaining) {
      throw new CommerceError(
        "invalid_data",
        `quantity exceeds remaining ${remaining} for ${received.id}`
      );
    }
  }

  const context = await loadReceiveContext(
    db,
    storeId,
    exchangeRow.orderId
  );
  const statements: unknown[] = [];
  let allReceived = true;
  let anyReceived = false;

  for (const item of exchangeItems) {
    const received = input.find((entry) => entry.id === item.id);
    const quantity = received?.quantity ?? 0;
    const damaged = received?.damagedQuantity ?? 0;
    const nextReceived = item.receivedQuantity + quantity;
    anyReceived ||= nextReceived > 0;
    allReceived &&= nextReceived >= item.quantity;

    if (quantity > 0 || damaged > 0) {
      statements.push(
        db
          .update(orderExchangeItem)
          .set({
            receivedQuantity: sql`${orderExchangeItem.receivedQuantity} + ${quantity}`,
            damagedQuantity: sql`${orderExchangeItem.damagedQuantity} + ${damaged}`,
          })
          .where(eq(orderExchangeItem.id, item.id))
      );
    }

    if (item.itemId) {
      enqueueReceivedUnitStatements(
        db,
        statements,
        storeId,
        context,
        item.itemId,
        quantity,
        damaged
      );
    }
  }

  const status: ReturnStatus =
    allReceived && anyReceived
      ? "received"
      : anyReceived
        ? "partially_received"
        : exchangeRow.status;

  statements.push(
    db
      .update(orderExchange)
      .set({
        status,
        ...(status === "received" && !exchangeRow.receivedAt
          ? { receivedAt: new Date() }
          : {}),
      })
      .where(
        and(
          eq(orderExchange.id, exchangeId),
          eq(orderExchange.storeId, storeId)
        )
      ),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "exchange.received",
      aggregateType: "exchange",
      aggregateId: exchangeId,
      payload: {
        exchange_id: exchangeId,
        order_id: exchangeRow.orderId,
        status,
        items: input,
      },
    })
  );

  await db.batch(statements as never);

  return await getExchangeForStore(db, storeId, exchangeId);
}

export async function refundExchangeForStore(
  db: CommerceDatabase,
  storeId: string,
  exchangeId: string,
  body: unknown,
  options: PaymentProviderOptions = {}
): Promise<OrderExchangeDTO> {
  const [exchangeRow] = await db
    .select()
    .from(orderExchange)
    .where(
      and(
        eq(orderExchange.id, exchangeId),
        eq(orderExchange.storeId, storeId)
      )
    )
    .limit(1);

  if (!exchangeRow) {
    throw new CommerceError("not_found", "Exchange not found");
  }
  if (exchangeRow.status === "canceled") {
    throw new CommerceError("conflict", "Exchange is canceled");
  }
  if (exchangeRow.status === "requested") {
    throw new CommerceError(
      "conflict",
      "Exchange must be received before refunding"
    );
  }

  const items = await db
    .select()
    .from(orderExchangeItem)
    .where(
      and(
        eq(orderExchangeItem.storeId, storeId),
        eq(orderExchangeItem.exchangeId, exchangeId),
        eq(orderExchangeItem.type, "return")
      )
    );
  const lines = await loadOrderLinesByIds(
    db,
    storeId,
    items
      .map((item) => item.itemId)
      .filter((id): id is string => Boolean(id))
  );
  const maxRefundable = items.reduce((sum, item) => {
    const line = item.itemId ? lines.get(item.itemId) : undefined;
    return sum + (line?.unitPrice ?? 0) * item.receivedQuantity;
  }, 0);

  const amount = parseRefundAmount(
    body,
    maxRefundable,
    exchangeRow.refundAmount
  );
  const paymentId = parseRefundPaymentId(body);
  const idempotencyKey =
    parseRefundIdempotencyKey(body) ?? `exchange:${exchangeId}`;
  const metadata = {
    ...(optionalMetadata(expectObject(body)) ?? {}),
    exchange_id: exchangeId,
  };

  if (paymentId) {
    await assertPaymentBelongsToOrder(
      db,
      storeId,
      paymentId,
      exchangeRow.orderId
    );
    const refundedAt = new Date();
    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      {
        amount,
        idempotency_key: idempotencyKey,
        metadata,
      },
      {
        ...options,
        extraStatements: (context) => [
          db
            .update(orderExchange)
            .set({
              refundAmount: sql`${orderExchange.refundAmount} + ${context.amount}`,
              refundedAt,
            })
            .where(
              and(
                eq(orderExchange.id, exchangeId),
                eq(orderExchange.storeId, storeId)
              )
            ),
        ],
      }
    );
    return await getExchangeForStore(db, storeId, exchangeId);
  }

  await db
    .update(orderExchange)
    .set({
      refundAmount: sql`${orderExchange.refundAmount} + ${amount}`,
      manualRefundAmount: sql`${orderExchange.manualRefundAmount} + ${amount}`,
      refundedAt: new Date(),
    })
    .where(
      and(
        eq(orderExchange.id, exchangeId),
        eq(orderExchange.storeId, storeId)
      )
    );

  return await getExchangeForStore(db, storeId, exchangeId);
}

// ---------------------------------------------------------------------------
// order changes
// ---------------------------------------------------------------------------

export async function listOrderChangesForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderChangeDTO[]> {
  await getOrderRow(db, storeId, orderId);
  const rows = await db
    .select()
    .from(orderChange)
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.orderId, orderId)
      )
    )
    .orderBy(desc(orderChange.createdAt));

  return await loadChangeDTOs(db, storeId, rows);
}

export async function getOrderChangeForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string
): Promise<OrderChangeDTO> {
  const row = await getChangeRow(db, storeId, changeId);
  const [dto] = await loadChangeDTOs(db, storeId, [row]);
  return dto;
}

export async function confirmOrderChangeForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string,
  actorId?: string
): Promise<OrderChangeDTO> {
  const changeRow = await getChangeRow(db, storeId, changeId);
  if (changeRow.status !== "requested") {
    throw new CommerceError(
      "conflict",
      `Order change is ${changeRow.status}`
    );
  }

  const orderRow = await getOrderRow(db, storeId, changeRow.orderId);
  if (orderRow.status === "canceled" || orderRow.status === "archived") {
    throw new CommerceError(
      "conflict",
      `Order is ${orderRow.status}`
    );
  }
  const newVersion = orderRow.version + 1;
  const statements: unknown[] = [];
  let addedTotal = 0;
  let addedTotals: LineTotals[] = [];

  if (changeRow.type === "return" || changeRow.type === "claim") {
    const items = await loadChangeEntityItems(db, storeId, changeRow);
    await validateReturnableItems(
      db,
      storeId,
      changeRow.orderId,
      { items, body: {} },
      changeRow.id
    );
    statements.push(
      ...(await buildRequestedStatements(
        db,
        storeId,
        changeRow.orderId,
        newVersion,
        items,
        "increase"
      ))
    );
  } else if (changeRow.type === "exchange") {
    const exchange = await getExchangeRowByChange(db, storeId, changeId);
    const items = await db
      .select()
      .from(orderExchangeItem)
      .where(
        and(
          eq(orderExchangeItem.storeId, storeId),
          eq(orderExchangeItem.exchangeId, exchange.id)
        )
      );

    const returnItems = items.filter((item) => item.type === "return");
    const returnPayload = returnItems.map((item) => ({
      id: item.itemId!,
      quantity: item.quantity,
    }));
    await validateReturnableItems(
      db,
      storeId,
      changeRow.orderId,
      { items: returnPayload, body: {} },
      changeRow.id
    );
    statements.push(
      ...(await buildRequestedStatements(
        db,
        storeId,
        changeRow.orderId,
        newVersion,
        returnPayload,
        "increase"
      ))
    );

    const taxAddress = await loadOrderTaxAddress(
      db,
      storeId,
      orderRow.shippingAddressId
    );

    for (const item of items.filter((entry) => entry.type === "add")) {
      const added = await buildAddedLineStatements(
        db,
        storeId,
        orderRow.id,
        orderRow.currencyCode,
        newVersion,
        item.variantId!,
        item.quantity,
        changeRow.id,
        taxAddress
      );
      statements.push(...added.statements);
      statements.push(
        db
          .update(orderExchangeItem)
          .set({ itemId: added.lineId })
          .where(eq(orderExchangeItem.id, item.id))
      );
      addedTotal += added.amount;
      addedTotals.push(added.totals);
    }
  }

  const latestSummary = await getLatestSummaryRow(
    db,
    storeId,
    changeRow.orderId
  );
  if (latestSummary) {
    const totals = {
      ...(latestSummary.totals as unknown as OrderTotalsDTO),
    };
    if (addedTotals.length > 0) {
      const sum = (pick: (line: LineTotals) => number) =>
        addedTotals.reduce((acc, line) => acc + pick(line), 0);

      const itemTotal = sum((line) => line.total);
      const itemSubtotal = sum((line) => line.subtotal);
      const itemTaxTotal = sum((line) => line.tax_total);
      const originalItemTotal = sum((line) => line.original_total);
      const originalItemSubtotal = sum((line) => line.original_subtotal);
      const originalItemTaxTotal = sum(
        (line) => line.original_tax_total
      );

      totals.item_total += itemTotal;
      totals.item_subtotal += itemSubtotal;
      totals.item_tax_total += itemTaxTotal;
      totals.original_item_total += originalItemTotal;
      totals.original_item_subtotal += originalItemSubtotal;
      totals.original_item_tax_total += originalItemTaxTotal;
      totals.total += itemTotal;
      totals.subtotal += itemSubtotal;
      totals.tax_total += itemTaxTotal;
    }
    statements.push(
      db.insert(orderSummary).values({
        id: newId(ID_PREFIX.orderSummary),
        storeId,
        orderId: changeRow.orderId,
        version: newVersion,
        totals: totals as unknown as Record<string, unknown>,
      })
    );
  }

  statements.push(
    db
      .update(order)
      .set({ version: newVersion })
      .where(
        and(
          eq(order.id, changeRow.orderId),
          eq(order.storeId, storeId),
          eq(order.version, orderRow.version)
        )
      ),
    db
      .update(orderChange)
      .set({
        status: "confirmed",
        version: newVersion,
        confirmedBy: actorId ?? null,
        confirmedAt: new Date(),
      })
      .where(
        and(
          eq(orderChange.id, changeId),
          eq(orderChange.status, "requested")
        )
      )
  );
  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order_change.confirmed",
      aggregateType: "order_change",
      aggregateId: changeId,
      payload: {
        order_change_id: changeId,
        order_id: changeRow.orderId,
        type: changeRow.type,
        version: newVersion,
      },
    })
  );

  await db.batch(statements as never);

  return await getOrderChangeForStore(db, storeId, changeId);
}

export async function declineOrderChangeForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string,
  actorId?: string
): Promise<OrderChangeDTO> {
  const changeRow = await getChangeRow(db, storeId, changeId);
  if (changeRow.status !== "requested") {
    throw new CommerceError(
      "conflict",
      `Order change is ${changeRow.status}`
    );
  }

  const now = new Date();
  const statements: unknown[] = [
    db
      .update(orderChange)
      .set({
        status: "declined",
        declinedBy: actorId ?? null,
        declinedAt: now,
      })
      .where(eq(orderChange.id, changeId)),
  ];
  statements.push(
    ...(await buildEntityCancelStatements(db, storeId, changeRow, now))
  );

  await db.batch(statements as never);

  return await getOrderChangeForStore(db, storeId, changeId);
}

export async function cancelOrderChangeForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string,
  actorId?: string
): Promise<OrderChangeDTO> {
  const changeRow = await getChangeRow(db, storeId, changeId);
  if (changeRow.status === "canceled") {
    throw new CommerceError("conflict", "Order change is already canceled");
  }
  if (changeRow.status === "confirmed") {
    throw new CommerceError(
      "conflict",
      "Confirmed order changes cannot be canceled"
    );
  }

  const now = new Date();
  const statements: unknown[] = [
    db
      .update(orderChange)
      .set({
        status: "canceled",
        canceledBy: actorId ?? null,
        canceledAt: now,
      })
      .where(eq(orderChange.id, changeId)),
  ];
  statements.push(
    ...(await buildEntityCancelStatements(db, storeId, changeRow, now))
  );

  await db.batch(statements as never);

  return await getOrderChangeForStore(db, storeId, changeId);
}

// ---------------------------------------------------------------------------
// versioning helpers
// ---------------------------------------------------------------------------

async function buildRequestedStatements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  version: number,
  items: { id: string; quantity: number }[],
  direction: "increase" | "decrease"
): Promise<unknown[]> {
  const latest = await loadLatestOrderItems(db, storeId, orderId);
  const statements: unknown[] = [];

  for (const item of items) {
    const current = latest.get(item.id);
    if (!current) {
      throw new CommerceError(
        "conflict",
        `Order item not found for line ${item.id}`
      );
    }

    const delta =
      direction === "increase" ? item.quantity : -item.quantity;

    statements.push(
      db.insert(orderItem).values({
        ...orderItemVersionValues(current, version),
        returnRequestedQuantity: Math.max(
          0,
          current.returnRequestedQuantity + delta
        ),
      })
    );
    latest.set(item.id, {
      ...current,
      returnRequestedQuantity: Math.max(
        0,
        current.returnRequestedQuantity + delta
      ),
    });
  }

  return statements;
}

async function buildRequestedRevertStatements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  change: OrderChangeRow,
  items: { id: string; quantity: number }[]
): Promise<unknown[]> {
  const orderRow = await getOrderRow(db, storeId, orderId);
  const statements = await buildRequestedStatements(
    db,
    storeId,
    orderId,
    orderRow.version + 1,
    items,
    "decrease"
  );
  statements.push(
    db
      .update(order)
      .set({ version: orderRow.version + 1 })
      .where(and(eq(order.id, orderId), eq(order.storeId, storeId))),
    db
      .update(orderChange)
      .set({ status: "canceled" })
      .where(eq(orderChange.id, change.id))
  );
  return statements;
}

function orderItemVersionValues(
  row: typeof orderItem.$inferSelect,
  version: number
) {
  return {
    id: newId(ID_PREFIX.orderItem),
    storeId: row.storeId,
    orderId: row.orderId,
    itemId: row.itemId,
    version,
    unitPrice: row.unitPrice,
    compareAtUnitPrice: row.compareAtUnitPrice,
    quantity: row.quantity,
    fulfilledQuantity: row.fulfilledQuantity,
    deliveredQuantity: row.deliveredQuantity,
    shippedQuantity: row.shippedQuantity,
    returnRequestedQuantity: row.returnRequestedQuantity,
    returnReceivedQuantity: row.returnReceivedQuantity,
    returnDismissedQuantity: row.returnDismissedQuantity,
    writtenOffQuantity: row.writtenOffQuantity,
    metadata: row.metadata,
  };
}

async function buildAddedLineStatements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  currencyCode: string,
  version: number,
  variantId: string,
  quantity: number,
  changeId: string,
  taxAddress: { countryCode: string | null; provinceCode: string | null } | null
): Promise<{
  statements: unknown[];
  lineId: string;
  amount: number;
  totals: LineTotals;
}> {
  const [variant] = await db
    .select({ variant: productVariant, product })
    .from(productVariant)
    .innerJoin(product, eq(productVariant.productId, product.id))
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId),
        isNull(productVariant.deletedAt),
        eq(product.storeId, storeId)
      )
    )
    .limit(1);

  if (!variant) {
    throw new CommerceError(
      "not_found",
      `Variant not found: ${variantId}`
    );
  }

  const [orderPricingContext] = await db
    .select({
      regionId: order.regionId,
      customerId: order.customerId,
    })
    .from(order)
    .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    .limit(1);
  const customerGroupIds = orderPricingContext?.customerId
    ? await getCustomerGroupIdsForCustomer(
        db,
        storeId,
        orderPricingContext.customerId
      )
    : [];

  const price = await resolvePriceForVariant(
    db,
    storeId,
    variantId,
    currencyCode,
    quantity,
    {
      context: {
        regionId: orderPricingContext?.regionId ?? null,
        customerId: orderPricingContext?.customerId ?? null,
        customerGroupIds,
        quantity,
      },
    }
  );
  if (!price) {
    throw new CommerceError(
      "invalid_data",
      `No price found for variant ${variantId} in ${currencyCode}`
    );
  }

  const [optionRows, links] = await Promise.all([
    db
      .select({ value: productOptionValue.value })
      .from(productVariantOption)
      .innerJoin(
        productOptionValue,
        eq(productVariantOption.optionValueId, productOptionValue.id)
      )
      .where(eq(productVariantOption.variantId, variantId)),
    db
      .select({
        inventoryItemId: productVariantInventoryItem.inventoryItemId,
        requiredQuantity: productVariantInventoryItem.requiredQuantity,
        requiresShipping: inventoryItem.requiresShipping,
      })
      .from(productVariantInventoryItem)
      .innerJoin(
        inventoryItem,
        eq(inventoryItem.id, productVariantInventoryItem.inventoryItemId)
      )
      .where(
        and(
          eq(productVariantInventoryItem.variantId, variantId),
          isNull(inventoryItem.deletedAt)
        )
      ),
  ]);

  const lineId = newId(ID_PREFIX.orderLineItem);
  const amount = price.amount * quantity;

  const computedTaxLines = await calculateCartTaxLinesForStore(
    db,
    storeId,
    taxAddress ?? { countryCode: null, provinceCode: null },
    [
      {
        id: lineId,
        productId: variant.product.id,
        productTypeId: variant.product.typeId ?? null,
        variantId,
      },
    ],
    []
  );
  const taxLines = computedTaxLines.items.get(lineId) ?? [];
  const totals = computeAmountTotals({
    unitAmount: price.amount,
    quantity,
    isTaxInclusive: false,
    adjustments: [],
    taxLines,
  });

  const statements: unknown[] = [
    db.insert(orderLineItem).values({
      id: lineId,
      storeId,
      orderId,
      title: variant.product.title,
      subtitle: variant.product.subtitle ?? null,
      thumbnail: variant.product.thumbnail ?? null,
      quantity,
      variantId,
      productId: variant.product.id,
      productTitle: variant.product.title,
      productDescription: variant.product.description ?? null,
      productSubtitle: variant.product.subtitle ?? null,
      productType: null,
      productTypeId: variant.product.typeId ?? null,
      productCollection: null,
      productHandle: variant.product.handle,
      variantSku: variant.variant.sku ?? null,
      variantBarcode: variant.variant.barcode ?? null,
      variantTitle: variant.variant.title,
      variantOptionValues: optionRows.map((row) => row.value),
      requiresShipping:
        links.length > 0
          ? links.some((link) => link.requiresShipping)
          : true,
      isDiscountable: variant.product.discountable,
      isGiftcard: variant.product.isGiftcard,
      isTaxInclusive: false,
      isCustomPrice: false,
      compareAtUnitPrice: null,
      unitPrice: price.amount,
      metadata: null,
    }),
    db.insert(orderItem).values({
      id: newId(ID_PREFIX.orderItem),
      storeId,
      orderId,
      itemId: lineId,
      version,
      unitPrice: price.amount,
      compareAtUnitPrice: null,
      quantity,
    }),
    db.insert(orderChangeAction).values({
      id: newId(ID_PREFIX.orderChangeAction),
      storeId,
      orderChangeId: changeId,
      orderId,
      action: "ITEM_ADD",
      reference: "order_line_item",
      referenceId: lineId,
      amount,
      details: { variant_id: variantId, quantity },
    }),
  ];

  for (const taxLine of taxLines) {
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

  if (!variant.variant.manageInventory) {
    return { statements, lineId, amount, totals };
  }

  for (const link of links) {
    const required = quantity * link.requiredQuantity;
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
        `No inventory level configured for variant ${variantId}`
      );
    }

    const withEnough = levels.find(
      (level) => level.stockedQuantity - level.reservedQuantity >= required
    );

    if (withEnough) {
      statements.push(
        db.insert(reservationItem).values({
          id: newId(ID_PREFIX.reservationItem),
          storeId,
          inventoryItemId: link.inventoryItemId,
          lineItemId: lineId,
          locationId: withEnough.locationId,
          quantity: required,
          allowBackorder: variant.variant.allowBackorder,
        })
      );
      continue;
    }

    if (variant.variant.allowBackorder) {
      statements.push(
        db.insert(reservationItem).values({
          id: newId(ID_PREFIX.reservationItem),
          storeId,
          inventoryItemId: link.inventoryItemId,
          lineItemId: lineId,
          locationId: levels[0].locationId,
          quantity: required,
          allowBackorder: true,
        })
      );
      continue;
    }

    let remaining = required;
    let totalAvailable = 0;
    for (const level of levels) {
      const available = level.stockedQuantity - level.reservedQuantity;
      totalAvailable += Math.max(0, available);
      if (remaining <= 0 || available <= 0) {
        continue;
      }
      const take = Math.min(remaining, available);
      statements.push(
        db.insert(reservationItem).values({
          id: newId(ID_PREFIX.reservationItem),
          storeId,
          inventoryItemId: link.inventoryItemId,
          lineItemId: lineId,
          locationId: level.locationId,
          quantity: take,
          allowBackorder: false,
        })
      );
      remaining -= take;
    }

    if (remaining > 0) {
      throw new CommerceError(
        "conflict",
        `Insufficient stock for variant ${variantId}: required ${required}, available ${totalAvailable}`
      );
    }
  }

  return { statements, lineId, amount, totals };
}

async function loadOrderTaxAddress(
  db: CommerceDatabase,
  storeId: string,
  addressId: string | null
): Promise<{ countryCode: string | null; provinceCode: string | null } | null> {
  if (!addressId) {
    return null;
  }
  const [row] = await db
    .select()
    .from(orderAddress)
    .where(
      and(
        eq(orderAddress.id, addressId),
        eq(orderAddress.storeId, storeId)
      )
    )
    .limit(1);

  return row
    ? { countryCode: row.countryCode ?? null, provinceCode: row.province ?? null }
    : null;
}

async function loadLatestOrderItems(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<Map<string, typeof orderItem.$inferSelect>> {
  const rows = await db
    .select()
    .from(orderItem)
    .where(
      and(eq(orderItem.storeId, storeId), eq(orderItem.orderId, orderId))
    );

  const latest = new Map<string, typeof orderItem.$inferSelect>();
  for (const row of rows) {
    const current = latest.get(row.itemId);
    if (!current || row.version > current.version) {
      latest.set(row.itemId, row);
    }
  }

  return latest;
}

async function getLatestSummaryRow(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<typeof orderSummary.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(orderSummary)
    .where(
      and(
        eq(orderSummary.storeId, storeId),
        eq(orderSummary.orderId, orderId)
      )
    )
    .orderBy(desc(orderSummary.version))
    .limit(1);

  return row ?? null;
}

// ---------------------------------------------------------------------------
// entity helpers
// ---------------------------------------------------------------------------

async function buildEntityCancelStatements(
  db: CommerceDatabase,
  storeId: string,
  change: OrderChangeRow,
  now: Date
): Promise<unknown[]> {
  const statements: unknown[] = [];

  if (change.type === "return") {
    const [row] = await db
      .select({ id: orderReturn.id })
      .from(orderReturn)
      .where(
        and(
          eq(orderReturn.storeId, storeId),
          eq(orderReturn.orderChangeId, change.id)
        )
      )
      .limit(1);
    if (row) {
      statements.push(
        db
          .update(orderReturn)
          .set({ status: "canceled", canceledAt: now })
          .where(eq(orderReturn.id, row.id))
      );
    }
  } else if (change.type === "claim") {
    const [row] = await db
      .select({ id: orderClaim.id })
      .from(orderClaim)
      .where(
        and(
          eq(orderClaim.storeId, storeId),
          eq(orderClaim.orderChangeId, change.id)
        )
      )
      .limit(1);
    if (row) {
      statements.push(
        db
          .update(orderClaim)
          .set({ status: "canceled", canceledAt: now })
          .where(eq(orderClaim.id, row.id))
      );
    }
  } else if (change.type === "exchange") {
    const [row] = await db
      .select({ id: orderExchange.id })
      .from(orderExchange)
      .where(
        and(
          eq(orderExchange.storeId, storeId),
          eq(orderExchange.orderChangeId, change.id)
        )
      )
      .limit(1);
    if (row) {
      statements.push(
        db
          .update(orderExchange)
          .set({ status: "canceled", canceledAt: now })
          .where(eq(orderExchange.id, row.id))
      );
    }
  }

  return statements;
}

async function loadChangeEntityItems(
  db: CommerceDatabase,
  storeId: string,
  change: OrderChangeRow
): Promise<{ id: string; quantity: number }[]> {
  if (change.type === "return") {
    const [returnRow] = await db
      .select({ id: orderReturn.id })
      .from(orderReturn)
      .where(
        and(
          eq(orderReturn.storeId, storeId),
          eq(orderReturn.orderChangeId, change.id)
        )
      )
      .limit(1);
    if (!returnRow) {
      return [];
    }
    const items = await db
      .select()
      .from(orderReturnItem)
      .where(eq(orderReturnItem.returnId, returnRow.id));
    return items.map((item) => ({
      id: item.itemId,
      quantity: item.quantity,
    }));
  }

  if (change.type === "claim") {
    const [claimRow] = await db
      .select({ id: orderClaim.id })
      .from(orderClaim)
      .where(
        and(
          eq(orderClaim.storeId, storeId),
          eq(orderClaim.orderChangeId, change.id)
        )
      )
      .limit(1);
    if (!claimRow) {
      return [];
    }
    const items = await db
      .select()
      .from(orderClaimItem)
      .where(eq(orderClaimItem.claimId, claimRow.id));
    return items.map((item) => ({
      id: item.itemId,
      quantity: item.quantity,
    }));
  }

  return [];
}

async function getExchangeRowByChange(
  db: CommerceDatabase,
  storeId: string,
  changeId: string
): Promise<OrderExchangeRow> {
  const [row] = await db
    .select()
    .from(orderExchange)
    .where(
      and(
        eq(orderExchange.storeId, storeId),
        eq(orderExchange.orderChangeId, changeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Exchange not found");
  }

  return row;
}

// ---------------------------------------------------------------------------
// inventory restock
// ---------------------------------------------------------------------------

async function loadAllocationsByLine(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<Map<string, InventoryAllocation[]>> {
  const fulfillments = await db
    .select()
    .from(fulfillment)
    .where(
      and(
        eq(fulfillment.storeId, storeId),
        eq(fulfillment.orderId, orderId),
        isNull(fulfillment.deletedAt),
        isNull(fulfillment.canceledAt)
      )
    );

  const map = new Map<string, InventoryAllocation[]>();
  for (const row of fulfillments) {
    for (const allocation of readAllocations(row.data)) {
      const list = map.get(allocation.item_id) ?? [];
      list.push(allocation);
      map.set(allocation.item_id, list);
    }
  }
  return map;
}

async function assertChangeConfirmed(
  db: CommerceDatabase,
  storeId: string,
  changeId: string | null
): Promise<void> {
  if (!changeId) {
    throw new CommerceError(
      "conflict",
      "Order change is required before receiving items"
    );
  }
  const change = await getChangeRow(db, storeId, changeId);
  if (change.status !== "confirmed") {
    throw new CommerceError(
      "conflict",
      `Order change is ${change.status}`
    );
  }
}

async function refreshReturnStatus(
  db: CommerceDatabase,
  storeId: string,
  returnId: string
): Promise<void> {
  const [row, items] = await Promise.all([
    getReturnRow(db, storeId, returnId),
    db
      .select()
      .from(orderReturnItem)
      .where(
        and(
          eq(orderReturnItem.storeId, storeId),
          eq(orderReturnItem.returnId, returnId)
        )
      ),
  ]);

  if (row.status === "canceled") {
    return;
  }

  const total = items.reduce((sum, item) => sum + item.quantity, 0);
  const received = items.reduce(
    (sum, item) => sum + item.receivedQuantity,
    0
  );
  const status =
    received <= 0
      ? "requested"
      : received >= total
        ? "received"
        : "partially_received";

  if (status === row.status && (status !== "received" || row.receivedAt)) {
    return;
  }

  await db
    .update(orderReturn)
    .set({
      status,
      ...(status === "received" && !row.receivedAt
        ? { receivedAt: new Date() }
        : {}),
    })
    .where(
      and(eq(orderReturn.id, returnId), eq(orderReturn.storeId, storeId))
    );
}

interface ReceiveContext {
  latestOrderItems: Map<string, typeof orderItem.$inferSelect>;
  priorReceived: Map<string, number>;
  allocations: Map<string, InventoryAllocation[]>;
  requirements: Map<string, LineComponentRequirements>;
}

async function loadReceiveContext(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<ReceiveContext> {
  const [latestOrderItems, priorReceived, allocations, requirements] =
    await Promise.all([
      loadLatestOrderItems(db, storeId, orderId),
      loadReceivedByLine(db, storeId, orderId),
      loadAllocationsByLine(db, storeId, orderId),
      loadComponentRequirements(db, storeId, orderId),
    ]);

  return { latestOrderItems, priorReceived, allocations, requirements };
}

function enqueueReceivedUnitStatements(
  db: CommerceDatabase,
  statements: unknown[],
  storeId: string,
  context: ReceiveContext,
  itemId: string,
  quantity: number,
  damaged: number
): void {
  if (quantity <= 0) {
    return;
  }

  const orderItemRow = context.latestOrderItems.get(itemId);
  if (orderItemRow) {
    statements.push(
      db
        .update(orderItem)
        .set({
          returnReceivedQuantity: sql`${orderItem.returnReceivedQuantity} + ${quantity}`,
        })
        .where(eq(orderItem.id, orderItemRow.id))
    );
  }

  enqueueRestock(
    db,
    statements,
    storeId,
    itemId,
    quantity,
    damaged,
    context.priorReceived.get(itemId) ?? 0,
    context.allocations,
    context.requirements
  );
}

/**
 * Resolves, per order line, the inventory components and how many component
 * units each ordered unit consumes. Restocking a returned unit must credit
 * those component units instead of treating the line quantity as stock.
 */
async function loadComponentRequirements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<Map<string, LineComponentRequirements>> {
  const lines = await db
    .select({ id: orderLineItem.id, variantId: orderLineItem.variantId })
    .from(orderLineItem)
    .where(
      and(
        eq(orderLineItem.storeId, storeId),
        eq(orderLineItem.orderId, orderId)
      )
    );

  const variantIds = Array.from(
    new Set(
      lines
        .map((line) => line.variantId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const [variants, links] = await Promise.all([
    variantIds.length > 0
      ? inChunks(variantIds, (part) =>
          db
            .select({
              id: productVariant.id,
              manageInventory: productVariant.manageInventory,
            })
            .from(productVariant)
            .where(
              and(
                eq(productVariant.storeId, storeId),
                inArray(productVariant.id, part)
              )
            )
        )
      : Promise.resolve([]),
    variantIds.length > 0
      ? inChunks(variantIds, (part) =>
          db
            .select({
              variantId: productVariantInventoryItem.variantId,
              inventoryItemId:
                productVariantInventoryItem.inventoryItemId,
              requiredQuantity:
                productVariantInventoryItem.requiredQuantity,
            })
            .from(productVariantInventoryItem)
            .innerJoin(
              inventoryItem,
              eq(
                inventoryItem.id,
                productVariantInventoryItem.inventoryItemId
              )
            )
            .where(
              and(
                inArray(productVariantInventoryItem.variantId, part),
                isNull(inventoryItem.deletedAt)
              )
            )
        )
      : Promise.resolve([]),
  ]);

  const managesByVariant = new Map(
    variants.map((variant) => [variant.id, variant.manageInventory])
  );
  const componentsByVariant = new Map<string, Map<string, number>>();
  for (const link of links) {
    const components =
      componentsByVariant.get(link.variantId) ??
      new Map<string, number>();
    components.set(link.inventoryItemId, link.requiredQuantity);
    componentsByVariant.set(link.variantId, components);
  }

  const result = new Map<string, LineComponentRequirements>();
  for (const line of lines) {
    const components =
      (line.variantId
        ? componentsByVariant.get(line.variantId)
        : undefined) ?? new Map<string, number>();
    result.set(line.id, {
      managesInventory:
        line.variantId
          ? (managesByVariant.get(line.variantId) ?? true)
          : true,
      components,
    });
  }

  return result;
}

function enqueueRestock(
  db: CommerceDatabase,
  statements: unknown[],
  storeId: string,
  lineId: string,
  receivedUnits: number,
  damagedUnits: number,
  priorReceivedUnits: number,
  allocations: Map<string, InventoryAllocation[]>,
  requirements: Map<string, LineComponentRequirements>
): void {
  const rows = allocations.get(lineId) ?? [];
  if (rows.length === 0) {
    return;
  }

  const requirement = requirements.get(lineId);
  let components = requirement?.components;
  if (!components || components.size === 0) {
    // Legacy fulfillments predate the component metadata; fall back to the
    // per-unit requirement recorded on the allocation when present.
    components = new Map<string, number>();
    for (const row of rows) {
      if (!components.has(row.inventory_item_id)) {
        components.set(row.inventory_item_id, row.required_quantity ?? 1);
      }
    }
  }

  const restockUnits = Math.max(0, receivedUnits - damagedUnits);

  for (const [inventoryItemId, perUnit] of components) {
    if (perUnit <= 0) {
      continue;
    }
    let skip = priorReceivedUnits * perUnit;
    let remaining = restockUnits * perUnit;

    for (const allocation of rows) {
      if (remaining <= 0) {
        break;
      }
      if (allocation.inventory_item_id !== inventoryItemId) {
        continue;
      }

      const skipped = Math.min(skip, allocation.quantity);
      skip -= skipped;
      const available = allocation.quantity - skipped;
      if (available <= 0) {
        continue;
      }

      const restock = Math.min(remaining, available);
      statements.push(
        db
          .update(inventoryLevel)
          .set({
            stockedQuantity: sql`${inventoryLevel.stockedQuantity} + ${restock}`,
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
      remaining -= restock;
    }
  }
}

async function loadReceivedByLine(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<Map<string, number>> {
  const returns = await db
    .select({ id: orderReturn.id })
    .from(orderReturn)
    .where(
      and(eq(orderReturn.storeId, storeId), eq(orderReturn.orderId, orderId))
    );

  if (returns.length === 0) {
    return new Map();
  }

  const items = await inChunks(
    returns.map((row) => row.id),
    (part) =>
      db
        .select()
        .from(orderReturnItem)
        .where(
          and(
            eq(orderReturnItem.storeId, storeId),
            inArray(orderReturnItem.returnId, part)
          )
        )
  );

  const map = new Map<string, number>();
  for (const item of items) {
    map.set(
      item.itemId,
      (map.get(item.itemId) ?? 0) + item.receivedQuantity
    );
  }
  return map;
}

function readAllocations(data: Record<string, unknown> | null): InventoryAllocation[] {
  if (!data || !Array.isArray(data.inventory_allocations)) {
    return [];
  }
  return (data.inventory_allocations as unknown[]).filter(
    (entry): entry is InventoryAllocation =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as InventoryAllocation).item_id === "string" &&
      typeof (entry as InventoryAllocation).inventory_item_id === "string" &&
      typeof (entry as InventoryAllocation).location_id === "string" &&
      typeof (entry as InventoryAllocation).quantity === "number"
  );
}

// ---------------------------------------------------------------------------
// loading
// ---------------------------------------------------------------------------

async function loadChangeDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: OrderChangeRow[]
): Promise<OrderChangeDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const actions = await inChunks(
    rows.map((row) => row.id),
    (part) =>
      db
        .select()
        .from(orderChangeAction)
        .where(
          and(
            eq(orderChangeAction.storeId, storeId),
            inArray(orderChangeAction.orderChangeId, part)
          )
        )
        .orderBy(asc(orderChangeAction.createdAt))
  );

  return rows.map((row) =>
    toOrderChangeDTO(
      row,
      actions.filter(
        (action: OrderChangeActionRow) =>
          action.orderChangeId === row.id
      )
    )
  );
}

async function getOrderRow(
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

async function getReturnRow(
  db: CommerceDatabase,
  storeId: string,
  returnId: string
) {
  const [row] = await db
    .select()
    .from(orderReturn)
    .where(
      and(
        eq(orderReturn.id, returnId),
        eq(orderReturn.storeId, storeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Return not found");
  }

  return row;
}

async function getChangeRow(
  db: CommerceDatabase,
  storeId: string,
  changeId: string
) {
  const [row] = await db
    .select()
    .from(orderChange)
    .where(
      and(
        eq(orderChange.id, changeId),
        eq(orderChange.storeId, storeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order change not found");
  }

  return row;
}

// ---------------------------------------------------------------------------
// input parsing
// ---------------------------------------------------------------------------

async function validateReturnableItems(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  input: { items: ChangeItemInput[]; body: Record<string, unknown> },
  excludeChangeId?: string
): Promise<ChangeItemInput[]> {
  const lineRows = await db
    .select()
    .from(orderLineItem)
    .where(
      and(
        eq(orderLineItem.storeId, storeId),
        eq(orderLineItem.orderId, orderId)
      )
    );
  const lineById = new Map(lineRows.map((line) => [line.id, line]));

  const [latestItems, pending] = await Promise.all([
    loadLatestOrderItems(db, storeId, orderId),
    loadPendingReturnQuantities(db, storeId, orderId, excludeChangeId),
  ]);

  for (const item of input.items) {
    const line = lineById.get(item.id);
    if (!line) {
      throw new CommerceError(
        "not_found",
        `Order line item not found: ${item.id}`
      );
    }
    const current = latestItems.get(item.id);
    const requested = current?.returnRequestedQuantity ?? 0;
    const pendingQuantity = pending.get(item.id) ?? 0;
    const remaining = line.quantity - requested - pendingQuantity;
    if (item.quantity > remaining) {
      throw new CommerceError(
        "invalid_data",
        `quantity exceeds remaining ${remaining} for item ${item.id}`
      );
    }
  }

  return input.items;
}

/**
 * Sums the quantities of returns, claims, and exchange return-items that are
 * requested but not yet confirmed, so concurrent requests cannot collectively
 * request more than the ordered quantity.
 */
async function loadPendingReturnQuantities(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  excludeChangeId?: string
): Promise<Map<string, number>> {
  const changes = await db
    .select({ id: orderChange.id })
    .from(orderChange)
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.orderId, orderId),
        eq(orderChange.status, "requested")
      )
    );
  const changeIds = changes
    .map((change) => change.id)
    .filter((id) => id !== excludeChangeId);

  const pending = new Map<string, number>();
  if (changeIds.length === 0) {
    return pending;
  }

  const [returnRows, claimRows, exchangeRows] = await Promise.all([
    inChunks(changeIds, (part) =>
      db
        .select({ id: orderReturn.id })
        .from(orderReturn)
        .where(inArray(orderReturn.orderChangeId, part))
    ),
    inChunks(changeIds, (part) =>
      db
        .select({ id: orderClaim.id })
        .from(orderClaim)
        .where(inArray(orderClaim.orderChangeId, part))
    ),
    inChunks(changeIds, (part) =>
      db
        .select({ id: orderExchange.id })
        .from(orderExchange)
        .where(inArray(orderExchange.orderChangeId, part))
    ),
  ]);

  const returnIds = returnRows.map((row) => row.id);
  const claimIds = claimRows.map((row) => row.id);
  const exchangeIds = exchangeRows.map((row) => row.id);

  const [returnItems, claimItems, exchangeItems] = await Promise.all([
    returnIds.length > 0
      ? inChunks(returnIds, (part) =>
          db
            .select()
            .from(orderReturnItem)
            .where(inArray(orderReturnItem.returnId, part))
        )
      : Promise.resolve([]),
    claimIds.length > 0
      ? inChunks(claimIds, (part) =>
          db
            .select()
            .from(orderClaimItem)
            .where(inArray(orderClaimItem.claimId, part))
        )
      : Promise.resolve([]),
    exchangeIds.length > 0
      ? inChunks(exchangeIds, (part) =>
          db
            .select()
            .from(orderExchangeItem)
            .where(
              and(
                inArray(orderExchangeItem.exchangeId, part),
                eq(orderExchangeItem.type, "return")
              )
            )
        )
      : Promise.resolve([]),
  ]);

  const add = (itemId: string, quantity: number) => {
    pending.set(itemId, (pending.get(itemId) ?? 0) + quantity);
  };
  for (const item of returnItems) {
    add(item.itemId, item.quantity);
  }
  for (const item of claimItems) {
    add(item.itemId, item.quantity);
  }
  for (const item of exchangeItems) {
    if (item.itemId) {
      add(item.itemId, item.quantity);
    }
  }

  return pending;
}

function parseChangeItemsInput(
  input: unknown,
  field: string
): { items: ChangeItemInput[]; body: Record<string, unknown> } {
  const body = expectObject(input);
  const raw = body[field];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a non-empty array`
    );
  }

  const seen = new Set<string>();
  const items = raw.map((value, index) => {
    const item = expectObject(value, `${field}[${index}]`);
    const id = requiredString(item, "id", { maxLength: 64 });
    const quantity = parsePositiveInt(item, "quantity", `${field}[${index}]`);
    if (seen.has(id)) {
      throw new CommerceError(
        "invalid_data",
        `Duplicate item: ${id}`
      );
    }
    seen.add(id);
    const reason = optionalString(item, "reason", { maxLength: 200 });
    const note = optionalString(item, "note", { maxLength: 1000 });

    return {
      id,
      quantity,
      ...(reason !== undefined ? { reason } : {}),
      ...(note !== undefined ? { note } : {}),
    };
  });

  return { items, body };
}

function parseAdditionalItems(
  body: Record<string, unknown>
): AdditionalItemInput[] {
  if (body.additional_items === undefined) {
    return [];
  }
  if (!Array.isArray(body.additional_items)) {
    throw new CommerceError(
      "invalid_data",
      "additional_items must be an array"
    );
  }

  return body.additional_items.map((value, index) => {
    const item = expectObject(
      value,
      `additional_items[${index}]`
    );
    return {
      variantId: requiredString(item, "variant_id", { maxLength: 64 }),
      quantity: parsePositiveInt(
        item,
        "quantity",
        `additional_items[${index}]`
      ),
    };
  });
}

function parseReceiveInput(
  input: unknown
): { id: string; quantity: number; damagedQuantity: number }[] {
  const body = expectObject(input);
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "items must be a non-empty array"
    );
  }

  return body.items.map((value, index) => {
    const item = expectObject(value, `items[${index}]`);
    const quantity = optionalNumber(item, "quantity");
    if (quantity === undefined || !Number.isInteger(quantity) || quantity < 0) {
      throw new CommerceError(
        "invalid_data",
        `items[${index}].quantity must be a non-negative integer`
      );
    }
    const damaged = optionalNumber(item, "damaged_quantity");
    if (
      damaged !== undefined &&
      (!Number.isInteger(damaged) || damaged < 0 || damaged > quantity)
    ) {
      throw new CommerceError(
        "invalid_data",
        `items[${index}].damaged_quantity must be between 0 and quantity`
      );
    }

    return {
      id: requiredString(item, "id", { maxLength: 64 }),
      quantity,
      damagedQuantity: damaged ?? 0,
    };
  });
}

async function assertPaymentBelongsToOrder(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  orderId: string
): Promise<void> {
  const [orderRow] = await db
    .select({ cartId: order.cartId })
    .from(order)
    .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    .limit(1);

  if (!orderRow) {
    throw new CommerceError("not_found", "Order not found");
  }

  const [row] = await db
    .select({ id: payment.id })
    .from(payment)
    .innerJoin(
      paymentCollection,
      eq(paymentCollection.id, payment.paymentCollectionId)
    )
    .where(
      and(
        eq(payment.id, paymentId),
        eq(payment.storeId, storeId),
        or(
          eq(paymentCollection.orderId, orderId),
          orderRow.cartId
            ? eq(paymentCollection.cartId, orderRow.cartId)
            : sql`0 = 1`
        )
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError(
      "invalid_data",
      "Payment does not belong to this order"
    );
  }
}

function parseRefundPaymentId(input: unknown): string | null {
  const body = expectObject(input);
  return optionalString(body, "payment_id", { maxLength: 64 }) ?? null;
}

function parseRefundIdempotencyKey(input: unknown): string | null {
  const body = expectObject(input);
  return (
    optionalString(body, "idempotency_key", { maxLength: 255 }) ?? null
  );
}

async function loadOrderLinesByIds(
  db: CommerceDatabase,
  storeId: string,
  ids: string[]
): Promise<Map<string, typeof orderLineItem.$inferSelect>> {
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) {
    return new Map();
  }

  const rows = await inChunks(unique, (part) =>
    db
      .select()
      .from(orderLineItem)
      .where(
        and(
          eq(orderLineItem.storeId, storeId),
          inArray(orderLineItem.id, part)
        )
      )
  );

  return new Map(rows.map((row) => [row.id, row]));
}

function parseRefundAmount(
  input: unknown,
  maxRefundable: number,
  alreadyRefunded: number
): number {
  const body = expectObject(input);
  const amount = optionalNumber(body, "amount");
  const remaining = maxRefundable - alreadyRefunded;

  if (remaining <= 0) {
    throw new CommerceError("conflict", "Nothing left to refund");
  }
  if (
    amount === undefined ||
    !Number.isInteger(amount) ||
    amount <= 0 ||
    amount > remaining
  ) {
    throw new CommerceError(
      "invalid_data",
      `amount must be between 1 and ${remaining}`
    );
  }

  return amount;
}

function parsePositiveInt(
  body: Record<string, unknown>,
  field: string,
  parent: string
): number {
  const value = optionalNumber(body, field);
  if (value === undefined || !Number.isInteger(value) || value <= 0) {
    throw new CommerceError(
      "invalid_data",
      `${parent}.${field} must be a positive integer`
    );
  }
  return value;
}

function metadataOf(
  body: Record<string, unknown>
): Record<string, unknown> | null {
  return optionalMetadata(body) ?? null;
}
