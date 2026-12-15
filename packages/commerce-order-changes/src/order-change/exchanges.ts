import { CommerceError, newId, ID_PREFIX, orderChange, orderExchange, orderExchangeItem, orderChangeAction, inChunks, toOrderExchangeDTO } from "@edgecart/commerce-core";
import type { CommerceDatabase, PaymentProviderOptions } from "@edgecart/commerce-core";
import type { ExchangeItemType, OrderExchangeDTO, ReturnStatus } from "@edgecart/contract";
import type {
  CreateExchangeInput,
  ReceiveExchangeInput,
  RefundExchangeInput,
} from "@edgecart/api-schemas";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { refundPaymentForStore } from "@edgecart/commerce-payments";
import { buildCustomerStatsReverseStatement } from "@edgecart/commerce-sales";
import { and, eq, asc, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadReceiveContext, enqueueReceivedUnitStatements } from "./_receive";
import {
  getOrderRow,
  validateReturnableItems,
  assertChangeConfirmed,
  loadOrderLinesByIds,
  assertRefundableAmount,
  assertPaymentBelongsToOrder,
} from "./_shared";

// ---------------------------------------------------------------------------
// exchanges
// ---------------------------------------------------------------------------

export async function createExchangeForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  input: CreateExchangeInput,
  actorId?: string
): Promise<OrderExchangeDTO> {
  const orderRow = await getOrderRow(db, storeId, orderId);
  if (orderRow.status === "canceled") {
    throw new CommerceError("conflict", "Order is canceled");
  }

  const returnItems = await validateReturnableItems(
    db,
    storeId,
    orderRow.id,
    input.returnItems
  );
  const additionalItems = input.additionalItems ?? [];

  const exchangeId = newId(ID_PREFIX.orderExchange);
  const changeId = newId(ID_PREFIX.orderChange);
  const now = new Date();
  const statements: BatchItem<"sqlite">[] = [
    db.insert(orderChange).values({
      id: changeId,
      storeId,
      orderId,
      type: "exchange",
      status: "requested",
      version: orderRow.version + 1,
      requestedBy: actorId ?? null,
      requestedAt: now,
      metadata: input.metadata ?? null,
    }),
    db.insert(orderExchange).values({
      id: exchangeId,
      storeId,
      orderId,
      orderChangeId: changeId,
      status: "requested",
      metadata: input.metadata ?? null,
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
        details: { itemId: item.id, quantity: item.quantity },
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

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
  body: ReceiveExchangeInput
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

  const input = body.items;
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
  const statements: BatchItem<"sqlite">[] = [];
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  return await getExchangeForStore(db, storeId, exchangeId);
}

export async function refundExchangeForStore(
  db: CommerceDatabase,
  storeId: string,
  exchangeId: string,
  body: RefundExchangeInput,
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

  const amount = body.amount;
  assertRefundableAmount(amount, maxRefundable, exchangeRow.refundAmount);
  const paymentId = body.paymentId;
  const idempotencyKey = body.idempotencyKey ?? `exchange:${exchangeId}`;
  const metadata = {
    ...(body.metadata ?? {}),
    exchangeId: exchangeId,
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
        idempotencyKey,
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

  await db.batch([
    db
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
      ),
    // Manual exchange refunds reduce net spend from the exchange row;
    // recompute in the same batch so stats converge with rebuild.
    buildCustomerStatsReverseStatement(db, {
      storeId,
      orderId: exchangeRow.orderId,
    }),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.refunded",
      aggregateType: "order",
      aggregateId: exchangeRow.orderId,
      payload: {
        order_id: exchangeRow.orderId,
        exchange_id: exchangeId,
        amount,
        source: "manual_exchange",
      },
    }),
  ]);

  return await getExchangeForStore(db, storeId, exchangeId);
}

