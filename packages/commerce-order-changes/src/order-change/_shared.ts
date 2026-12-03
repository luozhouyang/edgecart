import {
  orderItem,
  CommerceError,
  order,
  orderReturn,
  orderChange,
  orderLineItem,
  inChunks,
  orderClaim,
  orderExchange,
  orderReturnItem,
  orderClaimItem,
  orderExchangeItem,
  requiredString,
  optionalString,
  optionalNumber,
  payment,
  paymentCollection,
  optionalMetadata,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  Metadata,
} from "@edgecart/commerce-core";
import { and, eq, isNull, inArray, or, sql } from "drizzle-orm";

/** One `items[]` entry as accepted by the return/claim/exchange APIs. */
export interface ChangeItemRequest {
  id?: string;
  quantity?: number;
  reason?: string;
  note?: string;
}

/** One `items[]` entry as accepted by the receive APIs. */
export interface ReceiveItemRequest {
  id?: string;
  quantity?: number;
  damaged_quantity?: number;
}

/** Validated item consumed by the change services. */
export type ChangeItemInput = {
  id: string;
  quantity: number;
  reason?: string;
  note?: string;
};

export async function loadLatestOrderItems(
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

export async function assertChangeConfirmed(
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

export async function getOrderRow(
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

export async function getReturnRow(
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

export async function getChangeRow(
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

export async function validateReturnableItems(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  items: ChangeItemInput[],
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

  for (const item of items) {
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

  return items;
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

export function parseChangeItemsInput<
  T extends object,
  K extends keyof T & string,
>(
  input: T,
  field: K
): { items: ChangeItemInput[]; body: T } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  const raw = input[field] as ChangeItemRequest[] | undefined;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a non-empty array`
    );
  }

  const seen = new Set<string>();
  const items = raw.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new CommerceError(
        "invalid_data",
        `${field}[${index}] must be an object`
      );
    }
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

  return { items, body: input };
}

export function parseReceiveInput(input: {
  items?: ReceiveItemRequest[];
}): { id: string; quantity: number; damagedQuantity: number }[] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  const raw = input.items;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "items must be a non-empty array"
    );
  }

  return raw.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new CommerceError(
        "invalid_data",
        `items[${index}] must be an object`
      );
    }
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

export async function assertPaymentBelongsToOrder(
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

export function parseRefundPaymentId(input: {
  payment_id?: string;
}): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  return optionalString(input, "payment_id", { maxLength: 64 }) ?? null;
}

export function parseRefundIdempotencyKey(input: {
  idempotency_key?: string;
}): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  return (
    optionalString(input, "idempotency_key", { maxLength: 255 }) ?? null
  );
}

export async function loadOrderLinesByIds(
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

export function parseRefundAmount(
  input: { amount?: number },
  maxRefundable: number,
  alreadyRefunded: number
): number {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  const amount = optionalNumber(input, "amount");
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

export function parsePositiveInt<
  T extends object,
  K extends keyof T & string,
>(body: T, field: K, parent: string): number {
  const value = optionalNumber(body, field);
  if (value === undefined || !Number.isInteger(value) || value <= 0) {
    throw new CommerceError(
      "invalid_data",
      `${parent}.${field} must be a positive integer`
    );
  }
  return value;
}

export function metadataOf(body: { metadata?: Metadata }): Metadata | null {
  return optionalMetadata(body, "metadata") ?? null;
}
