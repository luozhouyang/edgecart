import { order, CommerceError, customer } from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { OrderDTO } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { and, eq, isNull } from "drizzle-orm";
import { loadOrderDTOs, getOrderById } from "./reads";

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

  // Drafts are admin-only until converted. Hide them even from the customer
  // they are assigned to, matching the draft service's not_found contract.
  if (row.status === "draft" || row.isDraftOrder) {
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
