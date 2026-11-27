import {
  order,
  CommerceError,
  inChunks,
  orderLineItem,
  orderShippingMethod,
  orderSummary,
  orderItem,
  orderLineItemAdjustment,
  orderLineItemTaxLine,
  orderShippingMethodAdjustment,
  orderShippingMethodTaxLine,
  orderAddress,
  toOrderLineItemDTO,
  computeAmountTotals,
  toOrderShippingMethodDTO,
  computeAggregateTotals,
  toOrderDTO,
  toOrderSummaryDTO,
} from "@edgecart/commerce-core";
import type {
  OrderDTO,
  CommerceDatabase,
  ListParams,
  OrderRow,
  OrderSummaryRow,
  OrderTotalsDTO,
} from "@edgecart/commerce-core";
import { eq, isNull, and, like, count, asc, desc, inArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

export interface OrderListResult {
  orders: OrderDTO[];
  count: number;
}

export interface OrderListFilters {
  status?: string;
  customerId?: string;
  email?: string;
  withDeleted?: boolean;
  extra?: SQL[];
}

export async function getOrderById(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  options: { withDeleted?: boolean } = {}
): Promise<OrderDTO> {
  const conditions: SQL[] = [eq(order.id, orderId), eq(order.storeId, storeId)];
  if (!options.withDeleted) {
    conditions.push(isNull(order.deletedAt));
  }

  const [row] = await db
    .select()
    .from(order)
    .where(and(...conditions))
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order not found");
  }

  const [dto] = await loadOrderDTOs(db, storeId, [row]);
  return dto;
}

export async function listOrdersForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: OrderListFilters = {}
): Promise<OrderListResult> {
  const conditions: SQL[] = [eq(order.storeId, storeId)];
  if (!filters.withDeleted) {
    conditions.push(isNull(order.deletedAt));
  }

  if (params.q) {
    conditions.push(like(order.email, `%${params.q}%`));
  }
  if (filters.status) {
    conditions.push(eq(order.status, filters.status as never));
  }
  if (filters.customerId) {
    conditions.push(eq(order.customerId, filters.customerId));
  }
  if (filters.email) {
    conditions.push(eq(order.email, filters.email.toLowerCase()));
  }
  if (filters.extra?.length) {
    conditions.push(...filters.extra);
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(order)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? order.updatedAt
      : params.order?.field === "display_id"
        ? order.displayId
        : order.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(order)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    orders: await loadOrderDTOs(db, storeId, rows),
    count: Number(value),
  };
}

// ---------------------------------------------------------------------------
// loaders
// ---------------------------------------------------------------------------

export async function loadOrderDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: OrderRow[]
): Promise<OrderDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const orderIds = rows.map((row) => row.id);

  const [lineRows, methodRows, summaryRows, orderItemRows] =
    await Promise.all([
      inChunks(orderIds, (part) =>
        db
          .select()
          .from(orderLineItem)
          .where(inArray(orderLineItem.orderId, part))
          .orderBy(asc(orderLineItem.createdAt))
      ),
      inChunks(orderIds, (part) =>
        db
          .select()
          .from(orderShippingMethod)
          .where(inArray(orderShippingMethod.orderId, part))
      ),
      inChunks(orderIds, (part) =>
        db
          .select()
          .from(orderSummary)
          .where(inArray(orderSummary.orderId, part))
      ),
      inChunks(orderIds, (part) =>
        db.select().from(orderItem).where(inArray(orderItem.orderId, part))
      ),
    ]);

  const lineIds = lineRows.map((line) => line.id);
  const methodIds = methodRows.map((method) => method.id);
  const addressIds = Array.from(
    new Set(
      rows
        .flatMap((row) => [row.shippingAddressId, row.billingAddressId])
        .filter((id): id is string => Boolean(id))
    )
  );

  const [
    lineAdjustments,
    lineTaxLines,
    methodAdjustments,
    methodTaxLines,
    addressRows,
  ] = await Promise.all([
    lineIds.length > 0
      ? inChunks(lineIds, (part) =>
          db
            .select()
            .from(orderLineItemAdjustment)
            .where(inArray(orderLineItemAdjustment.itemId, part))
        )
      : Promise.resolve([]),
    lineIds.length > 0
      ? inChunks(lineIds, (part) =>
          db
            .select()
            .from(orderLineItemTaxLine)
            .where(inArray(orderLineItemTaxLine.itemId, part))
        )
      : Promise.resolve([]),
    methodIds.length > 0
      ? inChunks(methodIds, (part) =>
          db
            .select()
            .from(orderShippingMethodAdjustment)
            .where(
              inArray(
                orderShippingMethodAdjustment.shippingMethodId,
                part
              )
            )
        )
      : Promise.resolve([]),
    methodIds.length > 0
      ? inChunks(methodIds, (part) =>
          db
            .select()
            .from(orderShippingMethodTaxLine)
            .where(
              inArray(
                orderShippingMethodTaxLine.shippingMethodId,
                part
              )
            )
        )
      : Promise.resolve([]),
    addressIds.length > 0
      ? inChunks(addressIds, (part) =>
          db
            .select()
            .from(orderAddress)
            .where(inArray(orderAddress.id, part))
        )
      : Promise.resolve([]),
  ]);

  const addressById = new Map(addressRows.map((row) => [row.id, row]));
  const latestOrderItem = new Map<string, (typeof orderItemRows)[number]>();
  for (const item of orderItemRows) {
    const key = `${item.orderId}:${item.itemId}`;
    const current = latestOrderItem.get(key);
    if (!current || item.version > current.version) {
      latestOrderItem.set(key, item);
    }
  }

  const latestSummary = new Map<string, OrderSummaryRow>();
  for (const summary of summaryRows) {
    const current = latestSummary.get(summary.orderId);
    if (!current || summary.version > current.version) {
      latestSummary.set(summary.orderId, summary);
    }
  }

  return rows.map((row) => {
    const orderLines = lineRows.filter((line) => line.orderId === row.id);
    const orderMethods = methodRows.filter(
      (method) => method.orderId === row.id
    );

    const items = orderLines.map((line) => {
      const adjustments = lineAdjustments.filter(
        (adjustment) => adjustment.itemId === line.id
      );
      const taxLines = lineTaxLines.filter(
        (taxLine) => taxLine.itemId === line.id
      );
      const orderItemRow = latestOrderItem.get(`${row.id}:${line.id}`);
      return toOrderLineItemDTO(
        line,
        orderItemRow?.version ?? 1,
        computeAmountTotals({
          unitAmount: line.unitPrice,
          quantity: line.quantity,
          isTaxInclusive: line.isTaxInclusive,
          adjustments,
          taxLines,
        }),
        adjustments,
        taxLines,
        orderItemRow ?? {}
      );
    });

    const shippingMethods = orderMethods.map((method) => {
      const adjustments = methodAdjustments.filter(
        (adjustment) => adjustment.shippingMethodId === method.id
      );
      const taxLines = methodTaxLines.filter(
        (taxLine) => taxLine.shippingMethodId === method.id
      );
      return toOrderShippingMethodDTO(
        method,
        computeAmountTotals({
          unitAmount: method.amount,
          quantity: 1,
          isTaxInclusive: method.isTaxInclusive,
          adjustments,
          taxLines,
        }),
        adjustments,
        taxLines
      );
    });

    const summaryRow = latestSummary.get(row.id) ?? null;
    const totals = summaryRow
      ? (summaryRow.totals as unknown as OrderTotalsDTO)
      : computeAggregateTotals(items, shippingMethods);

    return toOrderDTO(
      row,
      items,
      shippingMethods,
      summaryRow ? toOrderSummaryDTO(summaryRow, totals) : null,
      totals,
      row.shippingAddressId
        ? addressById.get(row.shippingAddressId) ?? null
        : null,
      row.billingAddressId ? addressById.get(row.billingAddressId) ?? null : null
    );
  });
}
