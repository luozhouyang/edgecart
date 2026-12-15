import { resolvePriceForVariant } from "@edgecart/commerce-catalog";
import {
  orderChange,
  CommerceError,
  orderExchangeItem,
  orderSummary,
  newId,
  ID_PREFIX,
  order,
  orderItem,
  productVariant,
  product,
  productOptionValue,
  productVariantOption,
  productVariantInventoryItem,
  inventoryItem,
  computeAmountTotals,
  totalsForChangeSnapshot,
  orderLineItem,
  orderChangeAction,
  orderLineItemTaxLine,
  inventoryLevel,
  reservationItem,
  orderAddress,
  orderReturn,
  orderClaim,
  orderExchange,
  orderReturnItem,
  orderClaimItem,
  inChunks,
  toOrderChangeDTO,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, OrderChangeRow, OrderExchangeRow, OrderChangeActionRow } from "@edgecart/commerce-core";
import type { OrderChangeDTO, LineTotals, TotalsSnapshot } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import {
  buildCustomerStatsTotalAdjustmentStatement,
  getCustomerGroupIdsForCustomer,
  calculateCartTaxLinesForStore,
} from "@edgecart/commerce-sales";
import { and, eq, desc, isNull, sql, inArray, asc } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  getOrderRow,
  getChangeRow,
  validateReturnableItems,
  loadLatestOrderItems,
} from "./_shared";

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
  const statements: BatchItem<"sqlite">[] = [];
  let addedTotal = 0;
  let addedTotals: LineTotals[] = [];
  // Only exchanges raise the order total; the stats adjustment rides the same
  // version bump below.
  let statsDelta = 0;

  if (changeRow.type === "return" || changeRow.type === "claim") {
    const items = await loadChangeEntityItems(db, storeId, changeRow);
    await validateReturnableItems(
      db,
      storeId,
      changeRow.orderId,
      items,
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
      returnPayload,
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
    const previousTotal = latestSummary.totals.total;
    const totals: TotalsSnapshot = totalsForChangeSnapshot(
      latestSummary.totals
    );
    if (addedTotals.length > 0) {
      const sum = (pick: (line: LineTotals) => number) =>
        addedTotals.reduce((acc, line) => acc + pick(line), 0);

      const itemTotal = sum((line) => line.total);
      const itemSubtotal = sum((line) => line.subtotal);
      const itemTaxTotal = sum((line) => line.taxTotal);
      const originalItemTotal = sum((line) => line.originalTotal);
      const originalItemSubtotal = sum((line) => line.originalSubtotal);
      const originalItemTaxTotal = sum(
        (line) => line.originalTaxTotal
      );

      totals.itemTotal += itemTotal;
      totals.itemSubtotal += itemSubtotal;
      totals.itemTaxTotal += itemTaxTotal;
      totals.originalItemTotal += originalItemTotal;
      totals.originalItemSubtotal += originalItemSubtotal;
      totals.originalItemTaxTotal += originalItemTaxTotal;
      totals.total += itemTotal;
      totals.subtotal += itemSubtotal;
      totals.taxTotal += itemTaxTotal;
    }
    statsDelta = totals.total - previousTotal;
    statements.push(
      db.insert(orderSummary).values({
        id: newId(ID_PREFIX.orderSummary),
        storeId,
        orderId: changeRow.orderId,
        version: newVersion,
        totals,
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
  if (changeRow.type === "exchange" && statsDelta !== 0) {
    // The order version update above makes the new summary current; the
    // adjustment is version-gated, default-currency-only and a no-op for
    // non-countable orders.
    statements.push(
      buildCustomerStatsTotalAdjustmentStatement(db, {
        storeId,
        orderId: changeRow.orderId,
        delta: statsDelta,
        expectedVersion: newVersion,
      })
    );
  }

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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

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
  const statements: BatchItem<"sqlite">[] = [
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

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
  const statements: BatchItem<"sqlite">[] = [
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

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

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
): Promise<BatchItem<"sqlite">[]> {
  const latest = await loadLatestOrderItems(db, storeId, orderId);
  const statements: BatchItem<"sqlite">[] = [];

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

export async function buildRequestedRevertStatements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  change: OrderChangeRow,
  items: { id: string; quantity: number }[]
): Promise<BatchItem<"sqlite">[]> {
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
  statements: BatchItem<"sqlite">[];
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
      .select({
        id: productOptionValue.id,
        optionId: productOptionValue.optionId,
        value: productOptionValue.value,
      })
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

  const statements: BatchItem<"sqlite">[] = [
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
      variantOptionValues: optionRows.map((row) => ({
        id: row.id,
        optionId: row.optionId,
        value: row.value,
      })),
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
      details: { variantId: variantId, quantity },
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
        providerId: taxLine.providerId,
        taxRateId: taxLine.taxRateId,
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
): Promise<BatchItem<"sqlite">[]> {
  const statements: BatchItem<"sqlite">[] = [];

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
