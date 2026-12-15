import {
  CommerceError,
  newId,
  ID_PREFIX,
  orderChange,
  orderReturn,
  orderReturnItem,
  orderChangeAction,
  inChunks,
  toOrderReturnDTO,
  orderItem,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, PaymentProviderOptions } from "@edgecart/commerce-core";
import type { OrderReturnDTO } from "@edgecart/contract";
import type {
  CreateReturnInput,
  ReceiveReturnInput,
  RefundReturnInput,
} from "@edgecart/api-schemas";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { refundPaymentForStore } from "@edgecart/commerce-payments";
import { buildCustomerStatsReverseStatement } from "@edgecart/commerce-sales";
import { and, eq, asc, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  loadReceivedByLine,
  loadAllocationsByLine,
  loadComponentRequirements,
  enqueueRestock,
} from "./_receive";
import {
  getOrderRow,
  validateReturnableItems,
  getReturnRow,
  assertChangeConfirmed,
  loadLatestOrderItems,
  loadOrderLinesByIds,
  assertRefundableAmount,
  assertPaymentBelongsToOrder,
  getChangeRow,
} from "./_shared";
import { buildRequestedRevertStatements } from "./changes";

// ---------------------------------------------------------------------------
// returns
// ---------------------------------------------------------------------------

export async function createReturnForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  input: CreateReturnInput,
  actorId?: string
): Promise<OrderReturnDTO> {
  const orderRow = await getOrderRow(db, storeId, orderId);
  if (orderRow.status === "canceled") {
    throw new CommerceError("conflict", "Order is canceled");
  }

  const items = await validateReturnableItems(
    db,
    storeId,
    orderRow.id,
    input.items
  );

  const returnId = newId(ID_PREFIX.orderReturn);
  const changeId = newId(ID_PREFIX.orderChange);
  const now = new Date();
  const statements: BatchItem<"sqlite">[] = [
    db.insert(orderChange).values({
      id: changeId,
      storeId,
      orderId,
      type: "return",
      status: "requested",
      version: orderRow.version + 1,
      requestedBy: actorId ?? null,
      requestedAt: now,
      metadata: input.metadata ?? null,
    }),
    db.insert(orderReturn).values({
      id: returnId,
      storeId,
      orderId,
      orderChangeId: changeId,
      status: "requested",
      metadata: input.metadata ?? null,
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
          itemId: item.id,
          quantity: item.quantity,
        },
      })
    );
  }

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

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
  body: ReceiveReturnInput
): Promise<OrderReturnDTO> {
  const returnRow = await getReturnRow(db, storeId, returnId);
  if (returnRow.status === "canceled") {
    throw new CommerceError("conflict", "Return is canceled");
  }
  await assertChangeConfirmed(db, storeId, returnRow.orderChangeId);

  const input = body.items;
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

  const statements: BatchItem<"sqlite">[] = [];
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  await refreshReturnStatus(db, storeId, returnId);

  return await getReturnForStore(db, storeId, returnId);
}

export async function refundReturnForStore(
  db: CommerceDatabase,
  storeId: string,
  returnId: string,
  body: RefundReturnInput,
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

  const amount = body.amount;
  assertRefundableAmount(amount, maxRefundable, returnRow.refundAmount);
  const paymentId = body.paymentId;
  // A return refund is idempotent by return id; additional partial refunds
  // on the same return must pass an explicit key.
  const idempotencyKey = body.idempotencyKey ?? `return:${returnId}`;
  const metadata = {
    ...(body.metadata ?? {}),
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
        idempotencyKey,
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

  await db.batch([
    db
      .update(orderReturn)
      .set({
        refundAmount: sql`${orderReturn.refundAmount} + ${amount}`,
        manualRefundAmount: sql`${orderReturn.manualRefundAmount} + ${amount}`,
        refundedAt: new Date(),
      })
      .where(
        and(eq(orderReturn.id, returnId), eq(orderReturn.storeId, storeId))
      ),
    // Manual refunds live on the return row rather than the payment
    // collection; recompute the buyer's net spend in the same batch so stats
    // converge with a later rebuild.
    buildCustomerStatsReverseStatement(db, {
      storeId,
      orderId: returnRow.orderId,
    }),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.refunded",
      aggregateType: "order",
      aggregateId: returnRow.orderId,
      payload: {
        order_id: returnRow.orderId,
        return_id: returnId,
        amount,
        source: "manual_return",
      },
    }),
  ]);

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
  const statements: BatchItem<"sqlite">[] = [];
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  return await getReturnForStore(db, storeId, returnId);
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
