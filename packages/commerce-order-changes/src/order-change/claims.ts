import {
  CommerceError,
  optionalString,
  newId,
  ID_PREFIX,
  orderChange,
  orderClaim,
  orderClaimItem,
  orderChangeAction,
  inChunks,
  toOrderClaimDTO,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  Metadata,
  OrderClaimDTO,
  ClaimType,
  ReturnStatus,
  PaymentProviderOptions,
} from "@edgecart/commerce-core";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { refundPaymentForStore } from "@edgecart/commerce-payments";
import { and, eq, asc, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadReceiveContext, enqueueReceivedUnitStatements } from "./_receive";
import {
  getOrderRow,
  parseChangeItemsInput,
  validateReturnableItems,
  metadataOf,
  assertChangeConfirmed,
  parseReceiveInput,
  loadOrderLinesByIds,
  parseRefundAmount,
  parseRefundPaymentId,
  parseRefundIdempotencyKey,
  assertPaymentBelongsToOrder,
} from "./_shared";
import type { ChangeItemRequest, ReceiveItemRequest } from "./_shared";

/** Raw body of `POST /orders/:id/claims`. */
export interface CreateClaimRequest {
  items?: ChangeItemRequest[];
  type?: string;
  metadata?: Metadata;
}

/** Raw body of `POST /claims/:id/receive`. */
export interface ReceiveClaimRequest {
  items?: ReceiveItemRequest[];
}

/** Raw body of `POST /claims/:id/refund`. */
export interface RefundClaimRequest {
  amount?: number;
  payment_id?: string;
  idempotency_key?: string;
  metadata?: Metadata;
}

// ---------------------------------------------------------------------------
// claims
// ---------------------------------------------------------------------------

export async function createClaimForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  body: CreateClaimRequest,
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
    input.items
  );
  const type =
    optionalString(input.body, "type", { maxLength: 20 }) === "replace"
      ? "replace"
      : "refund";

  const claimId = newId(ID_PREFIX.orderClaim);
  const changeId = newId(ID_PREFIX.orderChange);
  const now = new Date();
  const statements: BatchItem<"sqlite">[] = [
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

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
  body: ReceiveClaimRequest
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
  const statements: BatchItem<"sqlite">[] = [];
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  return await getClaimForStore(db, storeId, claimId);
}

export async function refundClaimForStore(
  db: CommerceDatabase,
  storeId: string,
  claimId: string,
  body: RefundClaimRequest,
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
    ...(metadataOf(body) ?? {}),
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
