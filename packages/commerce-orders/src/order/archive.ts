import {
  CommerceError,
  order,
  reservationItem,
  orderLineItem,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { OrderDTO } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { buildCustomerStatsReverseStatement } from "@edgecart/commerce-sales";
import { and, eq, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { getOrderRowForMutation } from "./cancel";
import { getOrderById } from "./reads";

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
    .select({
      id: order.id,
      status: order.status,
      customerId: order.customerId,
    })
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

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(order)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.storeId, storeId),
          isNull(order.deletedAt)
        )
      ),
  ];

  if (row.customerId) {
    // Deleting an archived completed order removes a countable order; the
    // recompute runs after the soft delete in the same batch.
    statements.push(
      buildCustomerStatsReverseStatement(db, { storeId, orderId })
    );
  }

  await db.batch(statements as never);
}
