import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import { CommerceError } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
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
  orderItem,
  orderLineItem,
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
} from "../schema/order-change";
import { fulfillment } from "../schema/fulfillment";
import {
  inventoryItem,
  inventoryLevel,
  productVariantInventoryItem,
  reservationItem,
} from "../schema/inventory";
import { buildOutboxEventStatement } from "./observability";
import { resolvePriceForVariant } from "./pricing";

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
  quantity: number;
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

  const items = await db
    .select()
    .from(orderReturnItem)
    .where(
      and(
        eq(orderReturnItem.storeId, storeId),
        inArray(
          orderReturnItem.returnId,
          rows.map((row) => row.id)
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

  const latestOrderItems = await loadLatestOrderItems(
    db,
    storeId,
    returnRow.orderId
  );
  const priorReceived = await loadReceivedByLine(
    db,
    storeId,
    returnRow.orderId
  );
  const allocations = await loadAllocationsByLine(
    db,
    storeId,
    returnRow.orderId
  );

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
      statements.push(
        db
          .update(orderReturnItem)
          .set({
            receivedQuantity: nextReceived,
            damagedQuantity: item.damagedQuantity + damaged,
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
              returnReceivedQuantity:
                orderItemRow.returnReceivedQuantity + quantity,
            })
            .where(eq(orderItem.id, orderItemRow.id))
        );
      }

      const restockQuantity = Math.max(
        0,
        quantity - damaged
      );
      const prior = priorReceived.get(item.itemId) ?? 0;
      enqueueRestock(
        db,
        statements,
        storeId,
        item.itemId,
        restockQuantity,
        prior,
        allocations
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
      .where(eq(orderReturn.id, returnId))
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

  const items = await db
    .select()
    .from(orderClaimItem)
    .where(
      and(
        eq(orderClaimItem.storeId, storeId),
        inArray(
          orderClaimItem.claimId,
          rows.map((row) => row.id)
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

  const items = await db
    .select()
    .from(orderExchangeItem)
    .where(
      and(
        eq(orderExchangeItem.storeId, storeId),
        inArray(
          orderExchangeItem.exchangeId,
          rows.map((row) => row.id)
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
  const newVersion = orderRow.version + 1;
  const statements: unknown[] = [];
  let addedTotal = 0;

  if (changeRow.type === "return" || changeRow.type === "claim") {
    const items = await loadChangeEntityItems(db, storeId, changeRow);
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
    statements.push(
      ...(await buildRequestedStatements(
        db,
        storeId,
        changeRow.orderId,
        newVersion,
        returnItems.map((item) => ({
          id: item.itemId!,
          quantity: item.quantity,
        })),
        "increase"
      ))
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
        changeRow.id
      );
      statements.push(...added.statements);
      statements.push(
        db
          .update(orderExchangeItem)
          .set({ itemId: added.lineId })
          .where(eq(orderExchangeItem.id, item.id))
      );
      addedTotal += added.amount;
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
    if (addedTotal > 0) {
      totals.item_total += addedTotal;
      totals.item_subtotal += addedTotal;
      totals.original_item_total += addedTotal;
      totals.original_item_subtotal += addedTotal;
      totals.total += addedTotal;
      totals.subtotal += addedTotal;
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
          eq(order.storeId, storeId)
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
      .where(eq(orderChange.id, changeId))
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
  changeId: string
): Promise<{ statements: unknown[]; lineId: string; amount: number }> {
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

  const price = await resolvePriceForVariant(
    db,
    storeId,
    variantId,
    currencyCode,
    quantity
  );
  if (!price) {
    throw new CommerceError(
      "invalid_data",
      `No price found for variant ${variantId} in ${currencyCode}`
    );
  }

  const optionRows = await db
    .select({ value: productOptionValue.value })
    .from(productVariantOption)
    .innerJoin(
      productOptionValue,
      eq(productVariantOption.optionValueId, productOptionValue.id)
    )
    .where(eq(productVariantOption.variantId, variantId));

  const lineId = newId(ID_PREFIX.orderLineItem);
  const amount = price.amount * quantity;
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
      requiresShipping: true,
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

  const links = await db
    .select({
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
        eq(productVariantInventoryItem.variantId, variantId),
        isNull(inventoryItem.deletedAt)
      )
    );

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
    const chosen =
      withEnough ??
      (variant.variant.allowBackorder ? levels[0] : undefined);

    if (!chosen) {
      const available =
        levels[0].stockedQuantity - levels[0].reservedQuantity;
      throw new CommerceError(
        "conflict",
        `Insufficient stock for variant ${variantId}: required ${required}, available ${available}`
      );
    }

    statements.push(
      db.insert(reservationItem).values({
        id: newId(ID_PREFIX.reservationItem),
        storeId,
        inventoryItemId: link.inventoryItemId,
        lineItemId: lineId,
        locationId: chosen.locationId,
        quantity: required,
        allowBackorder: variant.variant.allowBackorder,
      })
    );
  }

  return { statements, lineId, amount };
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

function enqueueRestock(
  db: CommerceDatabase,
  statements: unknown[],
  storeId: string,
  lineId: string,
  quantity: number,
  priorReceived: number,
  allocations: Map<string, InventoryAllocation[]>
): void {
  let remaining = quantity;
  const rows = allocations.get(lineId) ?? [];
  const totalAllocated = rows.reduce((sum, row) => sum + row.quantity, 0);
  let skip = Math.min(priorReceived, totalAllocated);

  for (const allocation of rows) {
    if (remaining <= 0) {
      break;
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
            eq(inventoryLevel.inventoryItemId, allocation.inventory_item_id),
            eq(inventoryLevel.locationId, allocation.location_id),
            isNull(inventoryLevel.deletedAt)
          )
        )
    );
    remaining -= restock;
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

  const items = await db
    .select()
    .from(orderReturnItem)
    .where(
      and(
        eq(orderReturnItem.storeId, storeId),
        inArray(
          orderReturnItem.returnId,
          returns.map((row) => row.id)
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

  const actions = await db
    .select()
    .from(orderChangeAction)
    .where(
      and(
        eq(orderChangeAction.storeId, storeId),
        inArray(
          orderChangeAction.orderChangeId,
          rows.map((row) => row.id)
        )
      )
    )
    .orderBy(asc(orderChangeAction.createdAt));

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
  input: { items: ChangeItemInput[]; body: Record<string, unknown> }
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

  const latestItems = await loadLatestOrderItems(db, storeId, orderId);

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
    const remaining = line.quantity - requested;
    if (item.quantity > remaining) {
      throw new CommerceError(
        "invalid_data",
        `quantity exceeds remaining ${remaining} for item ${item.id}`
      );
    }
  }

  return input.items;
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
