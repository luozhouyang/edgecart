import {
  paymentCollection,
  payment,
  inChunks,
  paymentSession,
  toPaymentCollectionDTO,
  capture,
  refund,
  toPaymentDTO,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams, PaymentCollectionRow, PaymentRow, CaptureRow, RefundRow } from "@edgecart/commerce-core";
import type { PaymentCollectionDTO, PaymentDTO } from "@edgecart/contract";
import { eq, and, count, asc, desc, inArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { getPaymentRow } from "./_shared";

export interface PaymentCollectionListResult {
  paymentCollections: PaymentCollectionDTO[];
  count: number;
}

export async function listPaymentCollectionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { status?: string; orderId?: string; cartId?: string } = {}
): Promise<PaymentCollectionListResult> {
  const conditions: SQL[] = [eq(paymentCollection.storeId, storeId)];
  if (filters.status) {
    conditions.push(eq(paymentCollection.status, filters.status as never));
  }
  if (filters.orderId) {
    conditions.push(eq(paymentCollection.orderId, filters.orderId));
  }
  if (filters.cartId) {
    conditions.push(eq(paymentCollection.cartId, filters.cartId));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(paymentCollection)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? paymentCollection.updatedAt
      : paymentCollection.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(paymentCollection)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    paymentCollections: await loadCollectionDTOs(db, storeId, rows),
    count: Number(value),
  };
}

export interface PaymentListResult {
  payments: PaymentDTO[];
  count: number;
}

export async function listPaymentsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { paymentCollectionId?: string } = {}
): Promise<PaymentListResult> {
  const conditions: SQL[] = [eq(payment.storeId, storeId)];
  if (filters.paymentCollectionId) {
    conditions.push(
      eq(payment.paymentCollectionId, filters.paymentCollectionId)
    );
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(payment)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? payment.updatedAt
      : payment.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(payment)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const rowsWithRelations = await loadPaymentDTOs(db, storeId, rows);
  return { payments: rowsWithRelations, count: Number(value) };
}

export async function getPaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string
): Promise<PaymentDTO> {
  const row = await getPaymentRow(db, storeId, paymentId);
  const [dto] = await loadPaymentDTOs(db, storeId, [row]);
  return dto;
}

export async function loadCollectionDTO(
  db: CommerceDatabase,
  storeId: string,
  row: PaymentCollectionRow
): Promise<PaymentCollectionDTO> {
  const [dto] = await loadCollectionDTOs(db, storeId, [row]);
  return dto;
}

async function loadCollectionDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: PaymentCollectionRow[]
): Promise<PaymentCollectionDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);

  const [sessions, paymentRows] = await Promise.all([
    inChunks(ids, (part) =>
      db
        .select()
        .from(paymentSession)
        .where(
          and(
            eq(paymentSession.storeId, storeId),
            inArray(paymentSession.paymentCollectionId, part)
          )
        )
        .orderBy(asc(paymentSession.createdAt))
    ),
    inChunks(ids, (part) =>
      db
        .select()
        .from(payment)
        .where(
          and(
            eq(payment.storeId, storeId),
            inArray(payment.paymentCollectionId, part)
          )
        )
        .orderBy(asc(payment.createdAt))
    ),
  ]);

  const paymentDTOs = await loadPaymentDTOs(db, storeId, paymentRows);
  const paymentDTOById = new Map(paymentDTOs.map((dto) => [dto.id, dto]));

  return rows.map((row) =>
    toPaymentCollectionDTO(
      row,
      sessions.filter(
        (session) => session.paymentCollectionId === row.id
      ),
      paymentRows
        .filter((paymentRow) => paymentRow.paymentCollectionId === row.id)
        .map((paymentRow) => paymentDTOById.get(paymentRow.id)!)
    )
  );
}

async function loadPaymentDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: PaymentRow[]
): Promise<PaymentDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);

  const [captures, refunds] = await Promise.all([
    inChunks(ids, (part) =>
      db
        .select()
        .from(capture)
        .where(
          and(
            eq(capture.storeId, storeId),
            inArray(capture.paymentId, part)
          )
        )
    ),
    inChunks(ids, (part) =>
      db
        .select()
        .from(refund)
        .where(
          and(eq(refund.storeId, storeId), inArray(refund.paymentId, part))
        )
    ),
  ]);

  const capturesByPayment = groupByPayment(captures);
  const refundsByPayment = groupByPayment(refunds);

  return rows.map((row) =>
    toPaymentDTO(
      row,
      capturesByPayment.get(row.id) ?? [],
      refundsByPayment.get(row.id) ?? []
    )
  );
}

function groupByPayment<T extends CaptureRow | RefundRow>(
  rows: T[]
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.paymentId) ?? [];
    list.push(row);
    map.set(row.paymentId, list);
  }
  return map;
}
