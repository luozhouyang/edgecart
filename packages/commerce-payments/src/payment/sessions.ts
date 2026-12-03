import { getCartForStore } from "@edgecart/commerce-cart";
import {
  CommerceError,
  order,
  paymentCollection,
  newId,
  ID_PREFIX,
  isUniqueViolation,
  paymentSession,
  payment,
  capture,
  cancelActivePaymentSessionsForAmountChange,
  optionalString,
  optionalMetadata,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  PaymentProviderOptions,
  PaymentCollectionDTO,
  PaymentSessionRow,
  PaymentCollectionRow,
  Metadata,
  ProviderData,
} from "@edgecart/commerce-core";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { getOrderById } from "@edgecart/commerce-orders";
import { and, eq, isNull, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  getCollectionRow,
  resolvePaymentProvider,
  resolveOrderId,
  orderPaymentStatusSql,
  paymentTargetIsTerminal,
} from "./_shared";
import { loadCollectionDTO } from "./reads";

export interface CreatePaymentCollectionRequest {
  cart_id?: string;
  order_id?: string;
  metadata?: Metadata;
}

export interface CreatePaymentSessionRequest {
  provider_id?: string;
  data?: ProviderData;
  context?: ProviderData;
  metadata?: Metadata;
}

export async function createPaymentCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreatePaymentCollectionRequest,
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  const input = parseCreateCollectionInput(body);

  if (!input.cartId && !input.orderId) {
    throw new CommerceError(
      "invalid_data",
      "cart_id or order_id is required"
    );
  }

  let cartId: string | null = input.cartId ?? null;
  let orderId: string | null = input.orderId ?? null;
  let amount: number;
  let currencyCode: string;

  if (orderId) {
    const existingOrder = await getOrderById(db, storeId, orderId);
    cartId = existingOrder.cart_id;
    amount = existingOrder.total;
    currencyCode = existingOrder.currency_code;
  } else {
    const cart = await getCartForStore(db, storeId, cartId!);
    amount = cart.total;
    currencyCode = cart.currency_code;

    const [existingOrder] = await db
      .select({ id: order.id })
      .from(order)
      .where(
        and(
          eq(order.storeId, storeId),
          eq(order.cartId, cartId!),
          isNull(order.deletedAt)
        )
      )
      .limit(1);
    orderId = existingOrder?.id ?? null;
  }

  const [existing] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        cartId
          ? eq(paymentCollection.cartId, cartId)
          : eq(paymentCollection.orderId, orderId!)
      )
    )
    .limit(1);

  if (existing) {
    return await refreshCollection(
      db,
      storeId,
      existing,
      {
        amount,
        cartId,
        orderId,
      },
      options
    );
  }

  if (amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      "Payment collection amount must be greater than zero"
    );
  }

  const collectionId = newId(ID_PREFIX.paymentCollection);

  try {
    await db.insert(paymentCollection).values({
      id: collectionId,
      storeId,
      cartId,
      orderId,
      currencyCode,
      amount,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [raced] = await db
        .select()
        .from(paymentCollection)
        .where(
          and(
            eq(paymentCollection.storeId, storeId),
            cartId
              ? eq(paymentCollection.cartId, cartId)
              : eq(paymentCollection.orderId, orderId!)
          )
        )
        .limit(1);
      if (raced) {
        return await loadCollectionDTO(db, storeId, raced);
      }
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(paymentCollection)
    .where(eq(paymentCollection.id, collectionId))
    .limit(1);

  return await loadCollectionDTO(db, storeId, row!);
}

export async function getPaymentCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string
): Promise<PaymentCollectionDTO> {
  const row = await getCollectionRow(db, storeId, collectionId);
  return await loadCollectionDTO(db, storeId, row);
}

export async function createPaymentSessionForStore(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string,
  body: CreatePaymentSessionRequest,
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  const input = parseCreateSessionInput(body);
  const collection = await getCollectionRow(db, storeId, collectionId);

  if (
    collection.status === "completed" ||
    collection.status === "canceled" ||
    collection.status === "failed"
  ) {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collection.status}`
    );
  }
  if (collection.status === "authorized") {
    throw new CommerceError(
      "conflict",
      "Payment collection is already authorized"
    );
  }

  const activeSessions = await db
    .select({
      id: paymentSession.id,
      providerId: paymentSession.providerId,
      data: paymentSession.data,
    })
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.storeId, storeId),
        eq(paymentSession.paymentCollectionId, collectionId),
        inArray(paymentSession.status, [
          "pending",
          "requires_more",
          "pending_authorization",
        ])
      )
    );

  // An *external* session with no provider data never got its
  // `client_secret`: the Worker failed between the intent call and the D1
  // write. It cannot be confirmed, so retire it rather than let it block a
  // replacement through the active-session unique index. Manual sessions
  // legitimately carry no data.
  const unusable = activeSessions.filter(
    (session) => session.providerId !== "manual" && session.data === null
  );
  if (unusable.length > 0) {
    await db
      .update(paymentSession)
      .set({ status: "error" })
      .where(
        and(
          eq(paymentSession.storeId, storeId),
          inArray(
            paymentSession.id,
            unusable.map((session) => session.id)
          ),
          eq(paymentSession.status, "pending")
        )
      );
  }

  if (activeSessions.length > unusable.length) {
    throw new CommerceError(
      "conflict",
      "A payment session is already active for this collection"
    );
  }

  const remainingAmount = collection.amount - collection.authorizedAmount;
  if (remainingAmount <= 0) {
    throw new CommerceError(
      "conflict",
      "Payment collection has no remaining authorized amount"
    );
  }

  const provider = resolvePaymentProvider(input.providerId, options);
  const sessionId = newId(ID_PREFIX.paymentSession);

  if (!provider.external) {
    try {
      await db.batch([
        db.insert(paymentSession).values({
          id: sessionId,
          storeId,
          paymentCollectionId: collectionId,
          currencyCode: collection.currencyCode,
          amount: remainingAmount,
          providerId: input.providerId,
          data: input.data ?? null,
          context: input.context ?? null,
          metadata: input.metadata ?? null,
        }),
        db
          .update(paymentCollection)
          .set({ status: "awaiting" })
          .where(
            and(
              eq(paymentCollection.id, collectionId),
              eq(paymentCollection.storeId, storeId)
            )
          ),
      ]);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "conflict",
          "A payment session is already active for this collection"
        );
      }
      throw error;
    }

    return await getPaymentCollectionForStore(db, storeId, collectionId);
  }

  if (!provider.createSession) {
    throw new CommerceError(
      "invalid_data",
      `Payment provider cannot create sessions: ${provider.id}`
    );
  }

  // External providers need a local session id before the provider call so
  // the provider idempotency key and metadata can refer to it. The row is
  // marked failed if the provider rejects the session.
  try {
    await db.insert(paymentSession).values({
      id: sessionId,
      storeId,
      paymentCollectionId: collectionId,
      currencyCode: collection.currencyCode,
      amount: remainingAmount,
      providerId: input.providerId,
      data: input.data ?? null,
      context: input.context ?? null,
      metadata: input.metadata ?? null,
      status: "pending",
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "A payment session is already active for this collection"
      );
    }
    throw error;
  }

  try {
    const result = await provider.createSession({
      storeId,
      collectionId,
      sessionId,
      amount: remainingAmount,
      currencyCode: collection.currencyCode,
      metadata: input.metadata ?? null,
    });

    await db.batch([
      db
        .update(paymentSession)
        .set({
          data: { ...(input.data ?? {}), ...result.data },
          status: result.status ?? "pending_authorization",
        })
        .where(
          and(
            eq(paymentSession.id, sessionId),
            eq(paymentSession.storeId, storeId)
          )
        ),
      db
        .update(paymentCollection)
        .set({ status: "awaiting" })
        .where(
          and(
            eq(paymentCollection.id, collectionId),
            eq(paymentCollection.storeId, storeId)
          )
        ),
    ]);
  } catch (error) {
    try {
      await db
        .update(paymentSession)
        .set({ status: "error" })
        .where(
          and(
            eq(paymentSession.id, sessionId),
            eq(paymentSession.storeId, storeId)
          )
        );
    } catch (updateError) {
      console.error(
        `Failed to mark payment session ${sessionId} as errored`,
        updateError
      );
    }
    throw error;
  }

  return await getPaymentCollectionForStore(db, storeId, collectionId);
}

interface FinalizeAuthorizationInput {
  data?: ProviderData;
  captured?: boolean;
  captureReference?: string | null;
  /**
   * Amount actually captured when the provider reports it. Defaults to the
   * session amount for providers that capture the full authorization.
   */
  capturedAmount?: number;
}

/**
 * Writes the payment row, collection counters and (when the provider already
 * captured the money) a capture row in one D1 batch. The unique index on
 * payment_session_id plus the payment amount trigger reject a concurrent
 * duplicate authorization atomically.
 */
export async function finalizePaymentAuthorization(
  db: CommerceDatabase,
  storeId: string,
  session: PaymentSessionRow,
  collection: PaymentCollectionRow,
  input: FinalizeAuthorizationInput = {}
): Promise<void> {
  const paymentId = newId(ID_PREFIX.payment);
  const now = new Date();
  const orderId = await resolveOrderId(db, storeId, collection);
  const captured = input.captured === true;
  const captureReference =
    input.captureReference ?? (captured ? paymentId : null);
  const capturedAmount =
    captured && input.capturedAmount !== undefined
      ? input.capturedAmount
      : session.amount;

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(paymentSession)
      .set({
        status: "authorized",
        authorizedAt: now,
        data: {
          ...(session.data ?? {}),
          ...(input.data ?? {}),
          authorized: true,
        },
      })
      .where(
        and(
          eq(paymentSession.id, session.id),
          inArray(paymentSession.status, [
            "pending",
            "requires_more",
            "pending_authorization",
            "authorized",
          ])
        )
      ),
    db.insert(payment).values({
      id: paymentId,
      storeId,
      paymentCollectionId: collection.id,
      paymentSessionId: session.id,
      amount: session.amount,
      currencyCode: session.currencyCode,
      providerId: session.providerId,
      data: {
        provider: session.providerId,
        authorized: true,
        ...(input.data ?? {}),
      },
      capturedAt: captured ? now : null,
    }),
    db
      .update(paymentCollection)
      .set({
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + ${session.amount}`,
        ...(captured
          ? {
              capturedAmount: sql`${paymentCollection.capturedAmount} + ${capturedAmount}`,
              completedAt: sql`CASE
                WHEN ${paymentCollection.capturedAmount} + ${capturedAmount} >= ${paymentCollection.amount}
                THEN ${now.getTime()}
                ELSE ${paymentCollection.completedAt}
              END`,
            }
          : {}),
        status: captured
          ? sql`CASE
              WHEN ${paymentCollection.capturedAmount} + ${capturedAmount} >= ${paymentCollection.amount}
              THEN 'completed'
              ELSE 'partially_captured'
            END`
          : sql`CASE
              WHEN ${paymentCollection.authorizedAmount} + ${session.amount} >= ${paymentCollection.amount}
              THEN 'authorized'
              ELSE 'partially_authorized'
            END`,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
  ];

  if (captured) {
    statements.push(
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId,
        paymentId,
        // A provider-side partial capture must be recorded at the amount
        // actually taken, otherwise refunds could exceed the captured money.
        amount: capturedAmount,
        reference: captureReference,
        metadata: { provider: session.providerId, source: "authorization" },
      })
    );
  }

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "payment.authorized",
      aggregateType: "payment",
      aggregateId: paymentId,
      payload: {
        payment_id: paymentId,
        payment_collection_id: collection.id,
        order_id: orderId,
        amount: session.amount,
      },
    })
  );

  if (captured) {
    statements.push(
      buildOutboxEventStatement(db, {
        storeId,
        eventType: "payment.captured",
        aggregateType: "payment",
        aggregateId: paymentId,
        payload: {
          payment_id: paymentId,
          payment_collection_id: collection.id,
          order_id: orderId,
          amount: capturedAmount,
          fully_captured: capturedAmount >= session.amount,
        },
      })
    );
  }

  if (orderId) {
    statements.push(
      db
        .update(order)
        .set({
          status: captured
            ? sql`CASE
                WHEN ${order.status} IN ('canceled', 'archived') THEN ${order.status}
                WHEN (SELECT ${paymentCollection.capturedAmount} >= ${paymentCollection.amount}
                      FROM ${paymentCollection} WHERE ${paymentCollection.id} = ${collection.id})
                THEN 'completed'
                ELSE ${order.status}
              END`
            : order.status,
          paymentStatus: orderPaymentStatusSql(collection.id),
        })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    );
  }

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }
}

export async function authorizePaymentSessionForStore(
  db: CommerceDatabase,
  storeId: string,
  sessionId: string,
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  const [session] = await db
    .select()
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.id, sessionId),
        eq(paymentSession.storeId, storeId)
      )
    )
    .limit(1);

  if (!session) {
    throw new CommerceError("not_found", "Payment session not found");
  }

  const collection = await getCollectionRow(
    db,
    storeId,
    session.paymentCollectionId
  );

  const [existingPayment] = await db
    .select({ id: payment.id })
    .from(payment)
    .where(eq(payment.paymentSessionId, sessionId))
    .limit(1);

  if (session.status === "authorized" && existingPayment) {
    return await getPaymentCollectionForStore(db, storeId, collection.id);
  }

  if (!["pending", "requires_more", "pending_authorization"].includes(session.status)) {
    throw new CommerceError(
      "conflict",
      `Payment session is ${session.status}`
    );
  }

  if (collection.authorizedAmount + session.amount > collection.amount) {
    throw new CommerceError(
      "conflict",
      "Payment collection is already fully authorized"
    );
  }

  if (await paymentTargetIsTerminal(db, storeId, collection)) {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collection.status}`
    );
  }

  const provider = resolvePaymentProvider(session.providerId, options);

  if (!provider.external) {
    try {
      await finalizePaymentAuthorization(db, storeId, session, collection);
    } catch (error) {
      if (isUniqueViolation(error)) {
        const [raced] = await db
          .select({ id: payment.id })
          .from(payment)
          .where(eq(payment.paymentSessionId, session.id))
          .limit(1);
        if (raced) {
          return await getPaymentCollectionForStore(db, storeId, collection.id);
        }
      }
      throw error;
    }
    return await getPaymentCollectionForStore(db, storeId, collection.id);
  }

  if (!provider.authorizeSession) {
    throw new CommerceError(
      "invalid_data",
      `Payment provider cannot authorize sessions: ${provider.id}`
    );
  }

  const result = await provider.authorizeSession({
    storeId,
    collectionId: collection.id,
    sessionId: session.id,
    amount: session.amount,
    currencyCode: session.currencyCode,
    sessionData: session.data,
  });

  if (result.status === "requires_action") {
    await db
      .update(paymentSession)
      .set({ status: "requires_more" })
      .where(
        and(
          eq(paymentSession.id, session.id),
          eq(paymentSession.storeId, storeId)
        )
      );
    throw new CommerceError(
      "conflict",
      "Payment is not authorized yet; complete the provider action first"
    );
  }

  if (result.status === "failed") {
    await db
      .update(paymentSession)
      .set({ status: "error" })
      .where(
        and(
          eq(paymentSession.id, session.id),
          eq(paymentSession.storeId, storeId)
        )
      );
    throw new CommerceError("conflict", "Payment authorization failed");
  }

  try {
    await finalizePaymentAuthorization(db, storeId, session, collection, {
      data: result.data,
      captured: result.status === "captured",
      captureReference: result.captureReference ?? null,
      capturedAmount:
        result.capturedAmount === null
          ? undefined
          : result.capturedAmount ?? undefined,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [raced] = await db
        .select({ id: payment.id })
        .from(payment)
        .where(eq(payment.paymentSessionId, session.id))
        .limit(1);
      if (raced) {
        return await getPaymentCollectionForStore(db, storeId, collection.id);
      }
    }
    throw error;
  }

  return await getPaymentCollectionForStore(db, storeId, collection.id);
}

/**
 * Reconciles a collection that already exists for a cart or order with the
 * cart's current total. The amount is never reduced below what has already
 * been authorized or captured, and terminal collections are left untouched.
 */
async function refreshCollection(
  db: CommerceDatabase,
  storeId: string,
  row: PaymentCollectionRow,
  current: {
    amount: number;
    cartId: string | null;
    orderId: string | null;
  },
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  if (row.status === "completed" || row.status === "canceled") {
    return await loadCollectionDTO(db, storeId, row);
  }

  const patch: {
    cartId?: string;
    orderId?: string;
    amount?: number;
    status?: SQL;
  } = {};

  if (current.cartId && !row.cartId) {
    patch.cartId = current.cartId;
  }
  if (current.orderId && !row.orderId) {
    patch.orderId = current.orderId;
  }
  if (current.amount > 0 && current.amount !== row.amount) {
    const floor = Math.max(row.authorizedAmount, row.capturedAmount);
    const nextAmount = Math.max(current.amount, floor);
    if (nextAmount !== row.amount) {
      patch.amount = nextAmount;
      // A raised total can outgrow what is authorized; the stored status must
      // follow, otherwise `createPaymentSessionForStore` would keep rejecting
      // the remainder session as "already authorized".
      patch.status = sql`CASE
        WHEN ${paymentCollection.capturedAmount} >= ${nextAmount} THEN 'completed'
        WHEN ${paymentCollection.capturedAmount} > 0 THEN 'partially_captured'
        WHEN ${paymentCollection.authorizedAmount} >= ${nextAmount} THEN 'authorized'
        WHEN ${paymentCollection.authorizedAmount} > 0 THEN 'partially_authorized'
        ELSE 'awaiting'
      END`;
    }
  }

  if (Object.keys(patch).length === 0) {
    return await loadCollectionDTO(db, storeId, row);
  }

  if (patch.amount !== undefined) {
    await cancelActivePaymentSessionsForAmountChange(
      db,
      storeId,
      row,
      patch.amount,
      options
    );
  }

  try {
    await db
      .update(paymentCollection)
      .set(patch)
      .where(
        and(
          eq(paymentCollection.id, row.id),
          eq(paymentCollection.storeId, storeId)
        )
      );
  } catch (error) {
    if (
      !isUniqueViolation(error) ||
      (!patch.cartId && !patch.orderId)
    ) {
      throw error;
    }
    // Another collection was linked to this cart/order concurrently; prefer
    // the existing linkage instead of surfacing a raw constraint failure.
    const [raced] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          patch.cartId
            ? eq(paymentCollection.cartId, patch.cartId)
            : eq(paymentCollection.orderId, patch.orderId!)
        )
      )
      .limit(1);
    if (raced) {
      return await loadCollectionDTO(db, storeId, raced);
    }
    throw new CommerceError(
      "conflict",
      "A payment collection already exists for this cart or order"
    );
  }

  const [updated] = await db
    .select()
    .from(paymentCollection)
    .where(eq(paymentCollection.id, row.id))
    .limit(1);

  return await loadCollectionDTO(db, storeId, updated ?? row);
}

function parseCreateCollectionInput(input: CreatePaymentCollectionRequest): {
  cartId?: string;
  orderId?: string;
  metadata?: Metadata;
} {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  const cartId = optionalString(input, "cart_id", { maxLength: 64 });
  const orderId = optionalString(input, "order_id", { maxLength: 64 });
  const metadata = optionalMetadata(input, "metadata");

  return {
    ...(cartId !== undefined ? { cartId } : {}),
    ...(orderId !== undefined ? { orderId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

/**
 * Provider session data is free-form per provider, but it must still be a JSON
 * object; the column stores the provider payload as-is.
 */
function parseProviderData(value: ProviderData, field: string): ProviderData {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CommerceError("invalid_data", `${field} must be an object`);
  }
  return value;
}

function parseCreateSessionInput(input: CreatePaymentSessionRequest): {
  providerId: string;
  data?: ProviderData;
  context?: ProviderData;
  metadata?: Metadata;
} {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  const providerId =
    optionalString(input, "provider_id", { maxLength: 64 }) ?? "manual";
  const metadata = optionalMetadata(input, "metadata");

  return {
    providerId,
    ...(input.data !== undefined
      ? { data: parseProviderData(input.data, "data") }
      : {}),
    ...(input.context !== undefined
      ? { context: parseProviderData(input.context, "context") }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}
