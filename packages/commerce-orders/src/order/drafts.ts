import {
  addLineItemToCart,
  createCartForStore,
  deleteCartLineItem,
  getCartForStore,
  updateCartLineItem,
} from "@edgecart/commerce-cart";
import {
  CommerceError,
  ID_PREFIX,
  cart as cartTable,
  cartAddress,
  newId,
  order,
  salesChannel,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams } from "@edgecart/commerce-core";
import type {
  AddLineItemInput,
  CreateDraftOrderInput,
  UpdateLineItemInput,
} from "@edgecart/api-schemas";
import type { CartDTO, OrderDTO } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { allocateOrderDisplayId } from "./_checkout";
import { getOrderById, listOrdersForStore } from "./reads";
import type { OrderListResult } from "./reads";

/**
 * A draft order is an order row in `draft` status plus the hidden cart that
 * holds its editable contents. The cart is never exposed through the
 * storefront: both the cart and the order carry a `draftOrder` metadata flag
 * and public cart routes reject it (see the storefront cart router).
 */
export interface DraftOrderDTO {
  order: OrderDTO;
  cart: CartDTO;
}

export async function createDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateDraftOrderInput
): Promise<DraftOrderDTO> {
  const cart = await createCartForStore(
    db,
    storeId,
    await resolveDraftSalesChannelIds(db, storeId, input.salesChannelId),
    {
      regionId: input.regionId,
      currencyCode: input.currencyCode,
      customerId: input.customerId,
      email: input.email,
      locale: input.locale,
      salesChannelId: input.salesChannelId,
      metadata: { draftOrder: true },
    }
  );

  const id = newId(ID_PREFIX.order);
  // The display id is allocated before the insert so the order and the
  // outbox event commit in one batch.
  const displayId = await allocateOrderDisplayId(db, storeId);

  const statements: BatchItem<"sqlite">[] = [
    db.insert(order).values({
      id,
      storeId,
      cartId: cart.id,
      displayId,
      regionId: cart.regionId,
      customerId: cart.customerId,
      salesChannelId: cart.salesChannelId,
      version: 1,
      status: "draft",
      isDraftOrder: true,
      email: cart.email,
      currencyCode: cart.currencyCode,
      locale: cart.locale,
      metadata: { draftOrder: true },
    }),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "draft_order.created",
      aggregateType: "order",
      aggregateId: id,
      payload: { order_id: id, cart_id: cart.id },
    }),
  ];

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  return await getDraftOrderForStore(db, storeId, id);
}

export async function getDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string
): Promise<DraftOrderDTO> {
  // `getOrderById` already scopes by store and excludes soft-deleted rows.
  const draft = await getOrderById(db, storeId, draftId);

  // A converted (or otherwise no longer draft) order must not be readable or
  // editable through the draft endpoints.
  if (draft.status !== "draft") {
    throw new CommerceError("not_found", "Draft order not found");
  }

  const cart = await getCartForStore(db, storeId, draft.cartId);
  return { order: draft, cart };
}

export async function listDraftOrdersForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<OrderListResult> {
  return await listOrdersForStore(db, storeId, params, {
    status: "draft",
  });
}

/**
 * Deletes a draft's order row, its hidden cart (cascading to the cart lines,
 * adjustments and promotions) and any cart-local addresses in one batch.
 *
 * Only `draft` orders are deleted: every other status keeps business history.
 * References to the cart from payment collections and order changes are
 * cleared by their `ON DELETE SET NULL` foreign keys; `order_change` rows
 * cascade with the order row itself.
 */
export async function deleteDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string
): Promise<void> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);

  const addressIds = [
    draft.cart.shippingAddress?.id,
    draft.cart.billingAddress?.id,
  ].filter((id): id is string => Boolean(id));

  const statements: BatchItem<"sqlite">[] = [];

  if (addressIds.length > 0) {
    statements.push(
      db
        .delete(cartAddress)
        .where(
          and(
            eq(cartAddress.storeId, storeId),
            inArray(cartAddress.id, addressIds)
          )
        )
    );
  }

  statements.push(
    db
      .delete(order)
      .where(
        and(
          eq(order.storeId, storeId),
          eq(order.id, draftId),
          eq(order.status, "draft")
        )
      ),
    db
      .delete(cartTable)
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, draft.cart.id)
        )
      ),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "draft_order.deleted",
      aggregateType: "order",
      aggregateId: draftId,
      payload: { order_id: draftId, cart_id: draft.cart.id },
    })
  );

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }
}

export async function addDraftLineItemForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: AddLineItemInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await addLineItemToCart(db, storeId, draft.cart.id, input);
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function updateDraftLineItemForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  lineId: string,
  input: UpdateLineItemInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await updateCartLineItem(db, storeId, draft.cart.id, lineId, input);
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function deleteDraftLineItemForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  lineId: string
): Promise<string> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  return await deleteCartLineItem(db, storeId, draft.cart.id, lineId);
}

/**
 * The sales channel list scopes a cart to channels the admin can see. An
 * explicit channel is still validated by the cart service; without one the
 * draft defaults to the store's first (oldest) channel, matching how a
 * publishable key picks its default channel.
 */
async function resolveDraftSalesChannelIds(
  db: CommerceDatabase,
  storeId: string,
  requestedId: string | undefined
): Promise<string[]> {
  if (requestedId) {
    return [requestedId];
  }

  const [channel] = await db
    .select({ id: salesChannel.id })
    .from(salesChannel)
    .where(
      and(
        eq(salesChannel.storeId, storeId),
        isNull(salesChannel.deletedAt)
      )
    )
    .orderBy(asc(salesChannel.createdAt))
    .limit(1);

  return channel ? [channel.id] : [];
}
