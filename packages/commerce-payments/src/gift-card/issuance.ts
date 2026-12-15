import {
  auditLog,
  CommerceError,
  currency,
  customer,
  errorMatchesConstraint,
  giftCard,
  giftCardTransaction,
  ID_PREFIX,
  isUniqueViolation,
  MAX_GIFT_CARD_AMOUNT,
  MAX_GIFT_CARD_UNITS_PER_LINE,
  MAX_GIFT_CARD_UNITS_PER_ORDER,
  newId,
  outboxEvent,
  storeCurrency,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  GiftCardRow,
  GiftCardTransactionRow,
  ListParams,
} from "@edgecart/commerce-core";
import type {
  CreateGiftCardRequest,
  ExtendGiftCardExpiryRequest,
  GiftCardDTO,
  GiftCardDetailDTO,
  GiftCardIssuedDTO,
  GiftCardRevealedDTO,
  GiftCardStatus,
  GiftCardTransactionDTO,
  OrderLineItemDTO,
} from "@edgecart/contract";
import { getOrderById } from "@edgecart/commerce-orders";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  canDecryptGiftCardCiphertextAsync,
  decryptGiftCardCode,
  encryptGiftCardCodeIfConfigured,
  generateGiftCardCode,
  getGiftCardRow,
  hashGiftCardCode,
  normalizeGiftCardCode,
} from "./ledger";

export interface GiftCardIssueOptions {
  /**
   * Enables the optional encrypted copy of the code. Without it the database
   * stores the hash only and a reveal is impossible by design.
   */
  encryptionKey?: string | null;
  /**
   * Rotation predecessors (for example `GIFT_CARD_ENCRYPTION_KEY_PREVIOUS`).
   * Decryption and revealability accept ciphertexts encrypted with any of
   * these keys while new writes always use `encryptionKey`.
   */
  previousEncryptionKeys?: string[] | null;
}

export interface GiftCardMutationOptions extends GiftCardIssueOptions {
  /** Better Auth user id used by the audit trail. */
  actorId?: string | null;
}

export interface GiftCardListResult {
  giftCards: GiftCardDTO[];
  count: number;
}

export interface GiftCardRevealOptions {
  revealAvailable?: boolean;
}

/**
 * Administrative reveal needs both a configured key and a card whose code was
 * encrypted with a key the current keyring can decrypt. Legacy v1 envelopes
 * are probed by decryption rather than assumed revealable.
 */
async function isRevealable(
  row: GiftCardRow,
  options: GiftCardIssueOptions
): Promise<boolean> {
  return await canDecryptGiftCardCiphertextAsync(
    row.codeCiphertext,
    options.encryptionKey,
    options.previousEncryptionKeys ?? []
  );
}

export function toGiftCardDTO(
  row: GiftCardRow,
  options: GiftCardRevealOptions = {}
): GiftCardDTO {
  return {
    id: row.id,
    codeLast4: row.codeLast4,
    currencyCode: row.currencyCode,
    initialAmount: row.initialAmount,
    balance: row.balance,
    status: row.status,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    customerId: row.customerId ?? null,
    orderId: row.orderId ?? null,
    revealAvailable: options.revealAvailable === true,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toGiftCardTransactionDTO(
  row: GiftCardTransactionRow
): GiftCardTransactionDTO {
  return {
    id: row.id,
    giftCardId: row.giftCardId,
    orderId: row.orderId ?? null,
    paymentId: row.paymentId ?? null,
    type: row.type,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    idempotencyKey: row.idempotencyKey ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

function parseExpiry(value: string | null | undefined): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new CommerceError("invalid_data", "expiresAt must be a valid date");
  }
  return date;
}

/** Canonical presentation form: `XXXX-XXXX-XXXX-XXXX`. */
function formatGiftCardCode(code: string): string {
  const normalized = normalizeGiftCardCode(code);
  return normalized.match(/.{4}/g)?.join("-") ?? normalized;
}

function normalizeCurrency(value: string): string {
  const currencyCode = value.trim().toLowerCase();
  if (!/^[a-z]{3}$/.test(currencyCode)) {
    throw new CommerceError(
      "invalid_data",
      "currencyCode must be a three-letter ISO code"
    );
  }
  return currencyCode;
}

/**
 * A gift card is only usable when its currency exists globally and is enabled
 * for the store. Stores with no configured currencies (legacy/test fixtures)
 * fall back to the global check so issuance keeps working until the currency
 * settings are populated.
 */
async function assertGiftCardCurrency(
  db: CommerceDatabase,
  storeId: string,
  currencyCode: string
): Promise<string> {
  const normalized = normalizeCurrency(currencyCode);
  const [global] = await db
    .select({ code: currency.code })
    .from(currency)
    .where(eq(currency.code, normalized))
    .limit(1);
  if (!global) {
    throw new CommerceError(
      "invalid_data",
      `Unsupported currency: ${normalized}`
    );
  }

  const enabled = await db
    .select({ currencyCode: storeCurrency.currencyCode })
    .from(storeCurrency)
    .where(eq(storeCurrency.storeId, storeId));
  if (
    enabled.length > 0 &&
    !enabled.some((row) => row.currencyCode === normalized)
  ) {
    throw new CommerceError(
      "invalid_data",
      `Currency ${normalized} is not enabled for this store`
    );
  }
  return normalized;
}

async function assertGiftCardReferences(
  db: CommerceDatabase,
  storeId: string,
  input: CreateGiftCardRequest
): Promise<void> {
  if (input.customerId) {
    const [row] = await db
      .select({ id: customer.id })
      .from(customer)
      .where(
        and(
          eq(customer.storeId, storeId),
          eq(customer.id, input.customerId),
          isNull(customer.deletedAt)
        )
      )
      .limit(1);
    if (!row) {
      throw new CommerceError("not_found", "Customer not found");
    }
  }

  if (input.lineItemId && !input.orderId) {
    throw new CommerceError(
      "invalid_data",
      "orderId is required with lineItemId"
    );
  }

  if (input.orderId) {
    const order = await getOrderById(db, storeId, input.orderId);
    if (
      input.lineItemId &&
      !order.items.some((item) => item.id === input.lineItemId)
    ) {
      throw new CommerceError(
        "invalid_data",
        "lineItemId does not belong to the order"
      );
    }
  }
}

interface GiftCardIssueExpectation {
  amount: number;
  currencyCode: string;
  customerId: string | null;
  expiresAtMs: number | null;
  orderId: string | null;
  lineItemId: string | null;
  sequence: number | null;
}

function issueExpectation(
  input: CreateGiftCardRequest,
  currencyCode: string,
  expiresAt: Date | null
): GiftCardIssueExpectation {
  return {
    amount: input.amount,
    currencyCode,
    customerId: input.customerId ?? null,
    expiresAtMs: expiresAt ? expiresAt.getTime() : null,
    orderId: input.orderId ?? null,
    lineItemId: input.lineItemId ?? null,
    sequence: input.sequence ?? null,
  };
}

/**
 * Reusing an idempotency key for a different request must not silently replay
 * an unrelated card. The comparison mirrors the persisted issuance fields.
 */
function assertGiftCardReplayMatches(
  card: GiftCardRow,
  expected: GiftCardIssueExpectation
): void {
  const matches =
    card.initialAmount === expected.amount &&
    card.currencyCode === expected.currencyCode &&
    (card.customerId ?? null) === expected.customerId &&
    (card.expiresAt ? card.expiresAt.getTime() : null) === expected.expiresAtMs &&
    (card.orderId ?? null) === expected.orderId &&
    (card.lineItemId ?? null) === expected.lineItemId &&
    (card.sequence ?? null) === expected.sequence;

  if (!matches) {
    throw new CommerceError(
      "conflict",
      "Idempotency key was already used for a different gift card request",
      "idempotency_key_reuse"
    );
  }
}

const INTERNAL_IDEMPOTENCY_PREFIX = "internal:";

async function findIssueByKey(
  db: CommerceDatabase,
  storeId: string,
  idempotencyKey: string
): Promise<GiftCardTransactionRow | null> {
  const [row] = await db
    .select()
    .from(giftCardTransaction)
    .where(
      and(
        eq(giftCardTransaction.storeId, storeId),
        eq(giftCardTransaction.idempotencyKey, idempotencyKey)
      )
    )
    .limit(1);
  return row ?? null;
}

/**
 * Replays an issuance retry. The plaintext code is only recoverable when it
 * was encrypted at issue time; otherwise the caller gets the card without a
 * code and must regenerate or reveal it.
 */
async function replayIssuedCard(
  db: CommerceDatabase,
  storeId: string,
  row: GiftCardTransactionRow,
  expected: GiftCardIssueExpectation,
  options: GiftCardIssueOptions
): Promise<GiftCardIssuedDTO> {
  if (row.type !== "issue") {
    throw new CommerceError(
      "conflict",
      "Idempotency key was already used for a different gift card operation",
      "idempotency_key_reuse"
    );
  }
  const card = await getGiftCardRow(db, storeId, row.giftCardId);
  assertGiftCardReplayMatches(card, expected);
  const revealAvailable = await isRevealable(card, options);
  const code = revealAvailable && card.codeCiphertext
    ? await decryptGiftCardCode(
        card.codeCiphertext,
        options.encryptionKey ?? "",
        options.previousEncryptionKeys ?? []
      )
    : null;
  return {
    giftCard: toGiftCardDTO(card, { revealAvailable }),
    code,
  };
}

/**
 * Issues a gift card and records the opening ledger row in one D1 batch.
 *
 * The code is returned exactly once, unless encryption is configured (then it
 * can be revealed/decrypted later). Repeating the same idempotency key — or
 * the same order line unit — replays the existing card instead of issuing a
 * second one.
 */
export async function createGiftCardForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateGiftCardRequest,
  options: GiftCardIssueOptions = {}
): Promise<GiftCardIssuedDTO> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new CommerceError("invalid_data", "amount must be a positive integer");
  }
  if (input.amount > MAX_GIFT_CARD_AMOUNT) {
    throw new CommerceError(
      "invalid_data",
      `amount cannot exceed ${MAX_GIFT_CARD_AMOUNT}`,
      "gift_card_amount_exceeded"
    );
  }
  const currencyCode = normalizeCurrency(input.currencyCode);
  const expiresAt = parseExpiry(input.expiresAt);
  const idempotencyKey = input.idempotencyKey?.trim() || null;

  if (idempotencyKey?.startsWith(INTERNAL_IDEMPOTENCY_PREFIX)) {
    throw new CommerceError(
      "invalid_data",
      "idempotencyKey uses a reserved prefix"
    );
  }

  if (input.sequence !== undefined) {
    if (!Number.isInteger(input.sequence) || input.sequence < 0) {
      throw new CommerceError(
        "invalid_data",
        "sequence must be a non-negative integer"
      );
    }
    if (!input.orderId || !input.lineItemId) {
      throw new CommerceError(
        "invalid_data",
        "sequence requires orderId and lineItemId"
      );
    }
  }

  const expected = issueExpectation(input, currencyCode, expiresAt);

  if (idempotencyKey) {
    const existing = await findIssueByKey(db, storeId, idempotencyKey);
    if (existing) {
      return await replayIssuedCard(
        db,
        storeId,
        existing,
        expected,
        options
      );
    }
  }

  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    throw new CommerceError(
      "invalid_data",
      "expiresAt must be in the future"
    );
  }

  await assertGiftCardCurrency(db, storeId, currencyCode);
  await assertGiftCardReferences(db, storeId, input);

  const code = generateGiftCardCode();
  const codeHash = await hashGiftCardCode(code, storeId);
  const codeLast4 = normalizeGiftCardCode(code).slice(-4);
  const codeCiphertext = await encryptGiftCardCodeIfConfigured(
    code,
    options.encryptionKey
  );
  const id = newId(ID_PREFIX.giftCard);

  try {
    await db.batch([
      db.insert(giftCard).values({
        id,
        storeId,
        codeHash,
        codeLast4,
        codeCiphertext,
        currencyCode,
        initialAmount: input.amount,
        balance: input.amount,
        expiresAt,
        customerId: input.customerId ?? null,
        orderId: input.orderId ?? null,
        lineItemId: input.lineItemId ?? null,
        sequence: input.sequence ?? null,
        metadata: input.metadata ?? null,
      }),
      db.insert(giftCardTransaction).values({
        id: newId(ID_PREFIX.giftCardTransaction),
        storeId,
        giftCardId: id,
        orderId: input.orderId ?? null,
        type: "issue",
        amount: input.amount,
        balanceAfter: input.amount,
        idempotencyKey,
        metadata: null,
      }),
      db.insert(outboxEvent).values({
        id: newId(ID_PREFIX.outboxEvent),
        storeId,
        eventType: "gift_card.issued",
        aggregateType: "gift_card",
        aggregateId: id,
        payload: {
          gift_card_id: id,
          amount: input.amount,
          currency_code: currencyCode,
          order_id: input.orderId ?? null,
          line_item_id: input.lineItemId ?? null,
          sequence: input.sequence ?? null,
          customer_id: input.customerId ?? null,
          code_last4: codeLast4,
        },
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      if (idempotencyKey) {
        const existing = await findIssueByKey(db, storeId, idempotencyKey);
        if (existing) {
          return await replayIssuedCard(
            db,
            storeId,
            existing,
            expected,
            options
          );
        }
      }
      if (input.orderId && input.lineItemId && input.sequence !== undefined) {
        const [existing] = await db
          .select()
          .from(giftCard)
          .where(
            and(
              eq(giftCard.storeId, storeId),
              eq(giftCard.orderId, input.orderId),
              eq(giftCard.lineItemId, input.lineItemId),
              eq(giftCard.sequence, input.sequence),
              isNull(giftCard.deletedAt)
            )
          )
          .limit(1);
        if (existing) {
          assertGiftCardReplayMatches(existing, expected);
          return {
            giftCard: toGiftCardDTO(existing, {
              revealAvailable: await isRevealable(existing, options),
            }),
            code: null,
          };
        }
      }
      throw new CommerceError(
        "conflict",
        "Gift card could not be issued; retry the request",
        "gift_card_conflict"
      );
    }
    throw error;
  }

  const card = await getGiftCardRow(db, storeId, id);
  return {
    giftCard: toGiftCardDTO(card, {
      revealAvailable: await isRevealable(card, options),
    }),
    code,
  };
}

/**
 * Splits an integer amount across `units` cards with the largest-remainder
 * method: every card gets the floor share and the leftover minor units are
 * handed out one at a time to the last cards, matching the plan convention
 * (remainder to the last unit), so the parts sum exactly to the total.
 */
export function allocateLargestRemainder(
  total: number,
  units: number
): number[] {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new CommerceError(
      "invalid_data",
      "total must be a non-negative integer"
    );
  }
  if (!Number.isSafeInteger(units) || units <= 0) {
    throw new CommerceError("invalid_data", "units must be a positive integer");
  }

  const share = Math.floor(total / units);
  const remainder = total - share * units;
  return Array.from({ length: units }, (_, index) =>
    index >= units - remainder ? share + 1 : share
  );
}

/**
 * Face value of the line: the pre-tax subtotal minus discounts. Gift cards
 * carry face value, not the tax portion of an order, so a tax-inclusive line
 * still issues `unitPrice * quantity - adjustments`. Tax refunds are handled
 * by the payment refund path, not by changing the card amount.
 */
function lineUnitTotal(line: OrderLineItemDTO): number {
  const adjustments = line.adjustments.reduce(
    (sum, adjustment) => sum + adjustment.amount,
    0
  );
  return line.unitPrice * line.quantity - adjustments;
}

function giftCardEncryptionRequired(): CommerceError {
  return new CommerceError(
    "unexpected_state",
    "GIFT_CARD_ENCRYPTION_KEY is required to issue purchased gift cards",
    "gift_card_encryption_required"
  );
}

export const GIFT_CARD_ORDER_NOT_FOUND_CODE = "gift_card_order_not_found";

/**
 * Narrow predicate for call sites that may safely skip issuance because the
 * paid order itself was deleted. It deliberately does not match a missing
 * customer or any other reference, which must remain a real error.
 */
export function isGiftCardOrderMissingError(error: unknown): boolean {
  return (
    error instanceof CommerceError &&
    error.type === "not_found" &&
    error.code === GIFT_CARD_ORDER_NOT_FOUND_CODE
  );
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof CommerceError && error.type === "not_found";
}

/**
 * A buyer whose account was deleted after checkout still owns the purchased
 * card; issue it without the dangling customer reference instead of failing
 * issuance through assertGiftCardReferences.
 */
async function resolveIssuanceCustomerId(
  db: CommerceDatabase,
  storeId: string,
  customerId: string | null
): Promise<string | undefined> {
  if (!customerId) {
    return undefined;
  }
  const [row] = await db
    .select({ id: customer.id })
    .from(customer)
    .where(
      and(
        eq(customer.storeId, storeId),
        eq(customer.id, customerId),
        isNull(customer.deletedAt)
      )
    )
    .limit(1);
  return row ? customerId : undefined;
}

/**
 * Issues one gift card per unit of every `isGiftcard` line on a fully paid
 * order.
 *
 * - Only runs when the order's payment status is `captured`; an unpaid or
 *   partially captured order returns an empty list.
 * - Uses the current order lines, so a removed line (quantity 0) or a line
 *   whose quantity changed after an edit issues exactly the missing units.
 * - The per-unit amount is the line face value (`unitPrice * quantity` minus
 *   discounts) allocated with the largest-remainder method.
 * - Requires `GIFT_CARD_ENCRYPTION_KEY` whenever a new unit still has to be
 *   issued: a purchased card without an encrypted copy can never be revealed
 *   to its buyer, so issuance fails closed instead of creating a hash-only
 *   card. A replay with nothing left to issue does not need the key.
 * - Idempotent: the unique `(order_id, line_item_id, sequence)` index makes
 *   a retry or a concurrent call skip units that already have a card. Only
 *   cards created by this call are returned; a concurrent loser observes the
 *   winner but does not report a second card for the same unit.
 */
export async function issueGiftCardsForOrder(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  options: GiftCardIssueOptions = {}
): Promise<GiftCardDTO[]> {
  let orderRow;
  try {
    orderRow = await getOrderById(db, storeId, orderId);
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new CommerceError(
        "not_found",
        "Order not found",
        GIFT_CARD_ORDER_NOT_FOUND_CODE
      );
    }
    throw error;
  }
  if (orderRow.paymentStatus !== "captured") {
    return [];
  }

  const giftLines = orderRow.items.filter(
    (line) => line.isGiftcard && line.quantity > 0
  );
  let totalUnits = 0;
  for (const line of giftLines) {
    if (line.quantity > MAX_GIFT_CARD_UNITS_PER_LINE) {
      console.error(
        `[gift-cards] order ${orderId} line ${line.id} has ${line.quantity} units; the limit is ${MAX_GIFT_CARD_UNITS_PER_LINE}`
      );
      throw new CommerceError(
        "invalid_data",
        `A gift card line cannot exceed ${MAX_GIFT_CARD_UNITS_PER_LINE} units`,
        "gift_card_quantity_exceeded"
      );
    }
    totalUnits += line.quantity;
  }
  if (totalUnits > MAX_GIFT_CARD_UNITS_PER_ORDER) {
    console.error(
      `[gift-cards] order ${orderId} has ${totalUnits} gift-card units; the limit is ${MAX_GIFT_CARD_UNITS_PER_ORDER}`
    );
    throw new CommerceError(
      "invalid_data",
      `An order cannot contain more than ${MAX_GIFT_CARD_UNITS_PER_ORDER} gift-card units`,
      "gift_card_quantity_exceeded"
    );
  }

  // One read for every purchase card already attached to this order, instead
  // of one query per unit on retries.
  const existingRows = await db
    .select()
    .from(giftCard)
    .where(
      and(
        eq(giftCard.storeId, storeId),
        eq(giftCard.orderId, orderId),
        isNotNull(giftCard.lineItemId),
        isNotNull(giftCard.sequence),
        isNull(giftCard.deletedAt)
      )
    );
  const existingUnits = new Set(
    existingRows.map((row) => `${row.lineItemId}:${row.sequence}`)
  );

  const pending: Array<{
    line: OrderLineItemDTO;
    sequence: number;
    amount: number;
  }> = [];
  for (const line of giftLines) {
    const total = lineUnitTotal(line);
    if (!Number.isSafeInteger(total) || total <= 0) {
      continue;
    }

    const perUnit = allocateLargestRemainder(total, line.quantity);
    for (let sequence = 0; sequence < line.quantity; sequence += 1) {
      const amount = perUnit[sequence];
      if (amount <= 0) {
        continue;
      }
      if (existingUnits.has(`${line.id}:${sequence}`)) {
        continue;
      }
      if (amount > MAX_GIFT_CARD_AMOUNT) {
        throw new CommerceError(
          "invalid_data",
          `Gift card face value cannot exceed ${MAX_GIFT_CARD_AMOUNT}`,
          "gift_card_amount_exceeded"
        );
      }
      pending.push({ line, sequence, amount });
    }
  }

  if (pending.length === 0) {
    return [];
  }

  if (!options.encryptionKey) {
    console.error(
      `[gift-cards] refusing to issue purchased cards for order ${orderId}: GIFT_CARD_ENCRYPTION_KEY is not configured`
    );
    throw giftCardEncryptionRequired();
  }

  const customerId = await resolveIssuanceCustomerId(
    db,
    storeId,
    orderRow.customerId
  );
  const issued: GiftCardDTO[] = [];
  for (const unit of pending) {
    const created = await createGiftCardForStore(
      db,
      storeId,
      {
        amount: unit.amount,
        currencyCode: orderRow.currencyCode,
        customerId,
        orderId,
        lineItemId: unit.line.id,
        sequence: unit.sequence,
      },
      options
    );
    // A concurrent caller may have created this exact purchase unit between
    // the read and the insert; the unique index replays it with no code.
    if (created.code !== null) {
      issued.push(created.giftCard);
    }
  }

  return issued;
}

export async function listGiftCardsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { status?: GiftCardStatus; customerId?: string; orderId?: string } = {},
  options: GiftCardIssueOptions = {}
): Promise<GiftCardListResult> {
  const conditions: SQL[] = [
    eq(giftCard.storeId, storeId),
    isNull(giftCard.deletedAt),
  ];
  if (filters.status) {
    conditions.push(eq(giftCard.status, filters.status));
  }
  if (filters.customerId) {
    conditions.push(eq(giftCard.customerId, filters.customerId));
  }
  if (filters.orderId) {
    conditions.push(eq(giftCard.orderId, filters.orderId));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(giftCard)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? giftCard.updatedAt
      : giftCard.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(giftCard)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    giftCards: await Promise.all(
      rows.map(async (row) =>
        toGiftCardDTO(row, {
          revealAvailable: await isRevealable(row, options),
        })
      )
    ),
    count: Number(value),
  };
}

/**
 * Store-scoped read used by the order confirmation email and the buyer's
 * order page. Only cards purchased by this order are returned; a card from
 * another store can never leak because the query is scoped by `storeId`.
 * Disabled cards stay visible (with their status) unless a status filter is
 * passed, so the buyer can still see a reversed purchase.
 */
export async function listGiftCardsForOrder(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  filters: { status?: GiftCardStatus } = {}
): Promise<GiftCardDTO[]> {
  const conditions: SQL[] = [
    eq(giftCard.storeId, storeId),
    eq(giftCard.orderId, orderId),
    isNull(giftCard.deletedAt),
  ];
  if (filters.status) {
    conditions.push(eq(giftCard.status, filters.status));
  }

  const rows = await db
    .select()
    .from(giftCard)
    .where(and(...conditions))
    .orderBy(
      asc(giftCard.createdAt),
      asc(giftCard.sequence),
      sql`${giftCard}.rowid`
    );

  return rows.map((row) => toGiftCardDTO(row));
}

/**
 * Reconciles purchased cards with the order's current state after an edit,
 * refund or cancellation. Only disables cards; it never creates, re-enables or
 * re-issues a card, and never touches a card's balance.
 *
 * - A canceled order or a fully refunded order disables every unused active
 *   purchase card. A partial refund keeps the cards active (documented policy:
 *   the buyer keeps the face value unless the whole purchase is reversed).
 * - Purchased cards that were already consumed (balance different from face
 *   value or a nonzero `redeem`/`adjust` ledger entry) are never disabled: an external
 *   provider refund cannot be rejected after the money moved, and revoking
 *   spent cards would make the provider refund bypass the local guard. The
 *   skipped cards stay active/usable and one system audit row is recorded per
 *   card (`reconcile-skip-consumed`). Local admin refund/cancel paths reject
 *   spent cards before reversing the purchase.
 * - Otherwise the current gift-card line quantities define the expected
 *   sequences. Lowering the quantity disables the highest unused sequences;
 *   removing a line disables every unused card from that line.
 * - Already-issued amounts are never recalculated: a later discount or unit
 *   price change keeps the card's issue-time face value.
 * - Idempotent and store-scoped. Missing orders are a no-op so a retry after
 *   deletion cannot fail a refund/cancel path.
 */
export async function reconcileGiftCardsForOrder(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  options: GiftCardIssueOptions = {}
): Promise<GiftCardDTO[]> {
  let orderRow;
  try {
    orderRow = await getOrderById(db, storeId, orderId, {
      withDeleted: true,
    });
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }

  const fullyReversed =
    orderRow.status === "canceled" || orderRow.paymentStatus === "refunded";
  const expectedQuantities = new Map<string, number>();
  if (!fullyReversed) {
    for (const line of orderRow.items) {
      if (line.isGiftcard && line.quantity > 0) {
        expectedQuantities.set(line.id, line.quantity);
      }
    }
  }

  const rows = await db
    .select()
    .from(giftCard)
    .where(
      and(
        eq(giftCard.storeId, storeId),
        eq(giftCard.orderId, orderId),
        isNotNull(giftCard.lineItemId),
        isNotNull(giftCard.sequence),
        eq(giftCard.status, "active"),
        isNull(giftCard.deletedAt)
      )
    )
    .orderBy(asc(giftCard.lineItemId), asc(giftCard.sequence));

  const consumedIds = await findConsumedGiftCardIds(db, storeId, rows);
  const disabled: GiftCardDTO[] = [];
  for (const row of rows) {
    const quantity = expectedQuantities.get(row.lineItemId ?? "");
    const keep =
      !fullyReversed &&
      quantity !== undefined &&
      (row.sequence ?? 0) < quantity;
    if (keep) {
      continue;
    }

    if (consumedIds.has(row.id)) {
      // Reversing the purchase must not revoke value that was already spent
      // (or adjusted). Leave the card active/usable and leave a durable audit
      // trail; local admin refund/cancel paths reject spent cards instead.
      await db
        .insert(auditLog)
        .values({
          id: `${ID_PREFIX.auditLog}_gift_card_reconcile_skip_${row.id}`,
          storeId,
          actorId: null,
          actorType: "system",
          method: "POST",
          path: `/api/gift-cards/${row.id}/reconcile`,
          resource: "gift-cards",
          resourceId: row.id,
          statusCode: 200,
          metadata: {
            action: "reconcile-skip-consumed",
            reason: "gift_card_already_redeemed",
            orderId,
            orderStatus: orderRow.status,
            paymentStatus: orderRow.paymentStatus,
          },
        })
        .onConflictDoNothing();
      continue;
    }

    try {
      disabled.push(
        await disableGiftCardForStore(db, storeId, row.id, options)
      );
    } catch (error) {
      if (isNotFoundError(error)) {
        continue;
      }
      throw error;
    }
  }

  return disabled;
}

/**
 * Identifies purchased gift cards that were consumed: their balance differs
 * from the issued face value, or a nonzero `redeem`/`adjust` ledger entry
 * exists (even if a later refund restored the balance).
 */
async function findConsumedGiftCardIds(
  db: CommerceDatabase,
  storeId: string,
  cards: Array<{ id: string; balance: number; initialAmount: number }>
): Promise<Set<string>> {
  const consumed = new Set<string>();
  for (const card of cards) {
    if (card.balance !== card.initialAmount) {
      consumed.add(card.id);
    }
  }
  const cardIds = cards.map((card) => card.id);
  if (cardIds.length === 0) {
    return consumed;
  }
  const debits = await db
    .select({ giftCardId: giftCardTransaction.giftCardId })
    .from(giftCardTransaction)
    .where(
      and(
        eq(giftCardTransaction.storeId, storeId),
        inArray(giftCardTransaction.giftCardId, cardIds),
        inArray(giftCardTransaction.type, ["redeem", "adjust"]),
        sql`${giftCardTransaction.amount} != 0`
      )
    );
  for (const debit of debits) {
    consumed.add(debit.giftCardId);
  }
  return consumed;
}

export async function getGiftCardForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  options: GiftCardIssueOptions = {}
): Promise<GiftCardDetailDTO> {
  const card = await getGiftCardRow(db, storeId, id);
  const transactions = await db
    .select()
    .from(giftCardTransaction)
    .where(
      and(
        eq(giftCardTransaction.storeId, storeId),
        eq(giftCardTransaction.giftCardId, id)
      )
    )
    .orderBy(asc(giftCardTransaction.createdAt));

  return {
    ...toGiftCardDTO(card, {
      revealAvailable: await isRevealable(card, options),
    }),
    transactions: transactions.map(toGiftCardTransactionDTO),
  };
}

const DISABLE_ATTEMPTS = 3;

/** Monotonic state timestamp so each transition has a distinct ledger key. */
function nextGiftCardStateUpdatedAt(previous: Date): Date {
  const now = Date.now();
  return new Date(now > previous.getTime() ? now : previous.getTime() + 1);
}

/**
 * Inserts a gift-card ledger row only when the immediately preceding guarded
 * card UPDATE changed a row (`changes() = 1`). A lost compare-and-set inserts
 * nothing, so a crash after batch commit can never leave a bogus transition
 * row with an idempotency key behind. Columns follow the `gift_card_transaction`
 * schema order, and `balance_after` reads the stored balance live inside the
 * batch so the 0043 trigger validates the post-update balance.
 */
function insertGiftCardTransactionIfCardUpdated(
  db: CommerceDatabase,
  values: {
    id: string;
    storeId: string;
    giftCardId: string;
    type: GiftCardTransactionRow["type"];
    amount: number;
    idempotencyKey: string;
    metadata: Record<string, string> | null;
  }
) {
  return db.insert(giftCardTransaction).select(
    db
      .select({
        id: sql`${values.id}`.as("id"),
        storeId: sql`${values.storeId}`.as("storeId"),
        giftCardId: sql`${values.giftCardId}`.as("giftCardId"),
        orderId: sql`NULL`.as("orderId"),
        paymentId: sql`NULL`.as("paymentId"),
        type: sql`${values.type}`.as("type"),
        amount: sql`${values.amount}`.as("amount"),
        balanceAfter: sql`(SELECT ${giftCard.balance} FROM ${giftCard} WHERE ${giftCard.id} = ${values.giftCardId} AND ${giftCard.storeId} = ${values.storeId})`.as(
          "balanceAfter"
        ),
        idempotencyKey: sql`${values.idempotencyKey}`.as("idempotencyKey"),
        metadata: (values.metadata
          ? sql`${JSON.stringify(values.metadata)}`
          : sql`NULL`
        ).as("metadata"),
        createdAt: sql`(unixepoch() * 1000)`.as("createdAt"),
      })
      .from(sql`(select 1)`)
      .where(sql`changes() = 1`)
  );
}

/**
 * Disables a card without touching its balance. The zero-amount `disable`
 * ledger row is written once per transition, in the same batch and only when
 * the guarded card UPDATE matched a row; a repeated call on the same disabled
 * state is an idempotent no-op. The internal ledger key includes the observed
 * `updatedAt`, and state timestamps advance monotonically, so a disable after
 * a later re-enable is a fresh transition instead of a key collision. A
 * concurrent balance or state movement misses the guard, inserts no ledger
 * row and retries from a fresh read.
 */
export async function disableGiftCardForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  options: GiftCardIssueOptions = {}
): Promise<GiftCardDTO> {
  for (let attempt = 0; attempt < DISABLE_ATTEMPTS; attempt += 1) {
    const card = await getGiftCardRow(db, storeId, id);
    if (card.status === "disabled") {
      return toGiftCardDTO(card, {
        revealAvailable: await isRevealable(card, options),
      });
    }

    const ledgerKey = `${INTERNAL_IDEMPOTENCY_PREFIX}gift-card-disable:${storeId}:${id}:${card.updatedAt.getTime()}`;
    const now = nextGiftCardStateUpdatedAt(card.updatedAt);
    const ledgerId = newId(ID_PREFIX.giftCardTransaction);
    try {
      const results = await db.batch([
        db
          .update(giftCard)
          .set({ status: "disabled", updatedAt: now })
          .where(
            and(
              eq(giftCard.storeId, storeId),
              eq(giftCard.id, id),
              eq(giftCard.status, "active"),
              eq(giftCard.updatedAt, card.updatedAt),
              sql`${giftCard.balance} = ${card.balance}`,
              isNull(giftCard.deletedAt)
            )
          )
          .returning({ id: giftCard.id }),
        // Must stay immediately after the guarded update: `changes()` is its
        // result, so a lost CAS inserts no ledger row at all.
        insertGiftCardTransactionIfCardUpdated(db, {
          id: ledgerId,
          storeId,
          giftCardId: id,
          type: "disable",
          amount: 0,
          idempotencyKey: ledgerKey,
          metadata: null,
        }),
        insertGiftCardOutboxIfPreviousChanged(db, {
          storeId,
          eventType: "gift_card.disabled",
          aggregateId: id,
          payload: {
            gift_card_id: id,
            status: "disabled",
            code_last4: card.codeLast4,
          },
        }),
      ]);

      const updatedRows =
        (results[0] as unknown as Array<{ id: string }> | undefined) ?? [];
      if (updatedRows.length === 0) {
        // The card changed between the read and the batch; the guarded insert
        // also matched zero rows, so retry from a fresh read.
        continue;
      }

      const updated = await getGiftCardRow(db, storeId, id);
      return toGiftCardDTO(updated, {
        revealAvailable: await isRevealable(updated, options),
      });
    } catch (error) {
      if (errorMatchesConstraint(error, "gift_card_balance_mismatch")) {
        continue;
      }
      const duplicateDisable =
        isUniqueViolation(error) &&
        (errorMatchesConstraint(error, "uq_gift_card_tx_idem") ||
          errorMatchesConstraint(
            error,
            "gift_card_transaction.idempotency_key"
          ));
      if (duplicateDisable) {
        const current = await getGiftCardRow(db, storeId, id);
        if (current.status === "disabled") {
          return toGiftCardDTO(current, {
            revealAvailable: await isRevealable(current, options),
          });
        }
        throw new CommerceError(
          "conflict",
          "Gift card could not be disabled; retry the operation",
          "gift_card_conflict"
        );
      }
      throw error;
    }
  }

  throw new CommerceError(
    "conflict",
    "Gift card changed concurrently; retry the operation",
    "gift_card_conflict"
  );
}

function giftCardAuditValues(
  auditId: string,
  storeId: string,
  id: string,
  action: "regenerate-code" | "reveal" | "enable" | "extend-expiry",
  actorId?: string | null,
  extra?: Record<string, string>
) {
  return {
    id: auditId,
    storeId,
    actorId: actorId ?? null,
    actorType: actorId ? "user" : "system",
    method: "POST",
    path: `/api/gift-cards/${id}/${action}`,
    resource: "gift-cards",
    resourceId: id,
    statusCode: 200,
    metadata: { action, ...(extra ?? {}) },
  };
}

/**
 * Inserts a gift-card outbox event only when the immediately preceding guarded
 * mutation changed a row (`changes() = 1`), so a lost compare-and-set cannot
 * leave an orphaned event behind.
 */
function insertGiftCardOutboxIfPreviousChanged(
  db: CommerceDatabase,
  input: {
    storeId: string;
    eventType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
  }
) {
  const id = newId(ID_PREFIX.outboxEvent);
  return db.insert(outboxEvent).select(
    db
      .select({
        id: sql`${id}`.as("id"),
        storeId: sql`${input.storeId}`.as("storeId"),
        eventType: sql`${input.eventType}`.as("eventType"),
        aggregateType: sql`'gift_card'`.as("aggregateType"),
        aggregateId: sql`${input.aggregateId}`.as("aggregateId"),
        payload: sql`${JSON.stringify(input.payload)}`.as("payload"),
        status: sql`'pending'`.as("status"),
        attempts: sql`0`.as("attempts"),
        availableAt: sql`(unixepoch() * 1000)`.as("availableAt"),
        processedAt: sql`NULL`.as("processedAt"),
        error: sql`NULL`.as("error"),
        metadata: sql`NULL`.as("metadata"),
        createdAt: sql`(unixepoch() * 1000)`.as("createdAt"),
        updatedAt: sql`(unixepoch() * 1000)`.as("updatedAt"),
      })
      .from(sql`(select 1)`)
      .where(sql`changes() = 1`)
  );
}

/**
 * Inserts an audit row only when the immediately preceding guarded mutation
 * changed a row (`changes() = 1`), so a lost compare-and-set cannot leave an
 * orphaned audit row behind. Columns follow the `audit_log` schema order.
 */
function insertGiftCardAuditIfPreviousChanged(
  db: CommerceDatabase,
  values: ReturnType<typeof giftCardAuditValues>
) {
  return db.insert(auditLog).select(
    db
      .select({
        id: sql`${values.id}`.as("id"),
        storeId: sql`${values.storeId}`.as("storeId"),
        actorId: (values.actorId === null
          ? sql`NULL`
          : sql`${values.actorId}`
        ).as("actorId"),
        actorType: sql`${values.actorType}`.as("actorType"),
        method: sql`${values.method}`.as("method"),
        path: sql`${values.path}`.as("path"),
        resource: sql`${values.resource}`.as("resource"),
        resourceId: sql`${values.resourceId}`.as("resourceId"),
        statusCode: sql`${values.statusCode}`.as("statusCode"),
        requestId: sql`NULL`.as("requestId"),
        ip: sql`NULL`.as("ip"),
        userAgent: sql`NULL`.as("userAgent"),
        metadata: sql`${JSON.stringify(values.metadata)}`.as("metadata"),
        createdAt: sql`(unixepoch() * 1000)`.as("createdAt"),
      })
      .from(sql`(select 1)`)
      .where(sql`changes() = 1`)
  );
}

const STATE_CHANGE_ATTEMPTS = 3;

/**
 * Re-enables a disabled card without touching its balance. Writes one
 * `enable` ledger row and one audit row in the same batch only when the
 * guarded card UPDATE matched a row; repeated calls are an idempotent no-op.
 */
export async function enableGiftCardForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  options: GiftCardMutationOptions = {}
): Promise<GiftCardDTO> {
  for (let attempt = 0; attempt < STATE_CHANGE_ATTEMPTS; attempt += 1) {
    const card = await getGiftCardRow(db, storeId, id);
    if (card.status === "active") {
      return toGiftCardDTO(card, { revealAvailable: await isRevealable(card, options) });
    }

    const ledgerKey = `${INTERNAL_IDEMPOTENCY_PREFIX}gift-card-enable:${storeId}:${id}:${card.updatedAt.getTime()}`;
    const now = nextGiftCardStateUpdatedAt(card.updatedAt);
    const ledgerId = newId(ID_PREFIX.giftCardTransaction);
    const auditId = newId(ID_PREFIX.auditLog);
    try {
      const results = await db.batch([
        db
          .update(giftCard)
          .set({ status: "active", updatedAt: now })
          .where(
            and(
              eq(giftCard.storeId, storeId),
              eq(giftCard.id, id),
              eq(giftCard.status, "disabled"),
              eq(giftCard.updatedAt, card.updatedAt),
              eq(giftCard.balance, card.balance),
              isNull(giftCard.deletedAt)
            )
          )
          .returning({ id: giftCard.id }),
        // Must stay immediately after the guarded update: `changes()` is its
        // result, so a lost CAS inserts no ledger row at all.
        insertGiftCardTransactionIfCardUpdated(db, {
          id: ledgerId,
          storeId,
          giftCardId: id,
          type: "enable",
          amount: 0,
          idempotencyKey: ledgerKey,
          metadata: { previousStatus: "disabled" },
        }),
        // Gated on the guarded ledger insert above (`changes() = 1`), which is
        // itself gated on the card update.
        insertGiftCardAuditIfPreviousChanged(
          db,
          giftCardAuditValues(
            auditId,
            storeId,
            id,
            "enable",
            options.actorId
          )
        ),
      ]);

      const updatedRows =
        (results[0] as unknown as Array<{ id: string }> | undefined) ?? [];
      if (updatedRows.length === 0) {
        // The card changed between the read and the batch; the guarded inserts
        // also matched zero rows, so retry from a fresh read.
        continue;
      }

      const updated = await getGiftCardRow(db, storeId, id);
      return toGiftCardDTO(updated, {
        revealAvailable: await isRevealable(updated, options),
      });
    } catch (error) {
      if (errorMatchesConstraint(error, "gift_card_balance_mismatch")) {
        continue;
      }
      const duplicateEnable =
        isUniqueViolation(error) &&
        (errorMatchesConstraint(error, "uq_gift_card_tx_idem") ||
          errorMatchesConstraint(
            error,
            "gift_card_transaction.idempotency_key"
          ));
      if (duplicateEnable) {
        const current = await getGiftCardRow(db, storeId, id);
        if (current.status === "active") {
          return toGiftCardDTO(current, {
            revealAvailable: await isRevealable(current, options),
          });
        }
        throw new CommerceError(
          "conflict",
          "Gift card could not be enabled; retry the operation",
          "gift_card_conflict"
        );
      }
      throw error;
    }
  }

  throw new CommerceError(
    "conflict",
    "Gift card changed concurrently; retry the operation",
    "gift_card_conflict"
  );
}

/**
 * Extends a card's expiry to a future date later than its current expiry.
 * Works for already-expired cards, writes one `extend_expiry` ledger row and
 * one audit row in the same batch only when the guarded card UPDATE matched a
 * row, and replays the same target as a no-op.
 */
export async function extendGiftCardExpiryForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  input: ExtendGiftCardExpiryRequest,
  options: GiftCardMutationOptions = {}
): Promise<GiftCardDTO> {
  const card = await getGiftCardRow(db, storeId, id);
  const nextExpiry = parseExpiry(input.expiresAt);
  if (!nextExpiry) {
    throw new CommerceError("invalid_data", "expiresAt is required");
  }
  if (nextExpiry.getTime() <= Date.now()) {
    throw new CommerceError(
      "invalid_data",
      "expiresAt must be in the future"
    );
  }
  if (!card.expiresAt) {
    throw new CommerceError(
      "invalid_data",
      "Gift card has no expiry to extend"
    );
  }
  if (nextExpiry.getTime() < card.expiresAt.getTime()) {
    throw new CommerceError(
      "invalid_data",
      "expiresAt must be later than the current expiry"
    );
  }
  if (nextExpiry.getTime() === card.expiresAt.getTime()) {
    return toGiftCardDTO(card, { revealAvailable: await isRevealable(card, options) });
  }

  const previousExpiresAt = card.expiresAt.toISOString();
  const nextExpiresAt = nextExpiry.toISOString();
  const ledgerKey = `${INTERNAL_IDEMPOTENCY_PREFIX}gift-card-extend-expiry:${storeId}:${id}:${nextExpiry.getTime()}`;
  const ledgerId = newId(ID_PREFIX.giftCardTransaction);
  const auditId = newId(ID_PREFIX.auditLog);
  const now = new Date();

  try {
    const results = await db.batch([
      db
        .update(giftCard)
        .set({ expiresAt: nextExpiry, updatedAt: now })
        .where(
          and(
            eq(giftCard.storeId, storeId),
            eq(giftCard.id, id),
            eq(giftCard.expiresAt, card.expiresAt),
            eq(giftCard.balance, card.balance),
            isNull(giftCard.deletedAt)
          )
        )
        .returning({ id: giftCard.id }),
      // Must stay immediately after the guarded update: `changes()` is its
      // result, so a lost CAS inserts no ledger row at all.
      insertGiftCardTransactionIfCardUpdated(db, {
        id: ledgerId,
        storeId,
        giftCardId: id,
        type: "extend_expiry",
        amount: 0,
        idempotencyKey: ledgerKey,
        metadata: { previousExpiresAt, expiresAt: nextExpiresAt },
      }),
      // Gated on the guarded ledger insert above (`changes() = 1`), which is
      // itself gated on the card update.
      insertGiftCardAuditIfPreviousChanged(
        db,
        giftCardAuditValues(
          auditId,
          storeId,
          id,
          "extend-expiry",
          options.actorId,
          { previousExpiresAt, expiresAt: nextExpiresAt }
        )
      ),
    ]);

    const updatedRows =
      (results[0] as unknown as Array<{ id: string }> | undefined) ?? [];
    if (updatedRows.length === 0) {
      // A concurrent request may have moved the expiry to the same target; a
      // replay of that committed transition is an idempotent no-op, while any
      // other concurrent change surfaces as a conflict.
      const current = await getGiftCardRow(db, storeId, id);
      if (current.expiresAt?.getTime() === nextExpiry.getTime()) {
        return toGiftCardDTO(current, {
          revealAvailable: await isRevealable(current, options),
        });
      }
      throw new CommerceError(
        "conflict",
        "Gift card changed concurrently; retry the operation",
        "gift_card_conflict"
      );
    }

    const updated = await getGiftCardRow(db, storeId, id);
    return toGiftCardDTO(updated, {
      revealAvailable: await isRevealable(updated, options),
    });
  } catch (error) {
    if (
      isUniqueViolation(error) &&
      (errorMatchesConstraint(error, "uq_gift_card_tx_idem") ||
        errorMatchesConstraint(error, "gift_card_transaction.idempotency_key"))
    ) {
      const current = await getGiftCardRow(db, storeId, id);
      if (current.expiresAt?.getTime() === nextExpiry.getTime()) {
        return toGiftCardDTO(current, {
          revealAvailable: await isRevealable(current, options),
        });
      }
      throw new CommerceError(
        "conflict",
        "Gift card expiry changed concurrently; retry the operation",
        "gift_card_conflict"
      );
    }
    if (errorMatchesConstraint(error, "gift_card_balance_mismatch")) {
      throw new CommerceError(
        "conflict",
        "Gift card changed concurrently; retry the operation",
        "gift_card_conflict"
      );
    }
    throw error;
  }
}

/**
 * Guards full refund/cancel of an order that sold gift cards. If any
 * purchased card was consumed (balance below face value or a redeem/adjust
 * debit in the ledger), reversing the order would make the redeemed value
 * free, so reject with `gift_card_already_redeemed`.
 */
export async function assertPurchasedGiftCardsUnusedForOrder(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<void> {
  const cards = await db
    .select()
    .from(giftCard)
    .where(
      and(
        eq(giftCard.storeId, storeId),
        eq(giftCard.orderId, orderId),
        isNotNull(giftCard.lineItemId),
        isNotNull(giftCard.sequence),
        isNull(giftCard.deletedAt)
      )
    );
  if (cards.length === 0) {
    return;
  }

  const consumed = await findConsumedGiftCardIds(db, storeId, cards);

  if (consumed.size > 0) {
    throw new CommerceError(
      "conflict",
      "Purchased gift cards have already been redeemed; spent cards block full refund or cancellation",
      "gift_card_already_redeemed"
    );
  }
}

/**
 * Rotates the code immediately: the old code stops resolving because only the
 * new hash is stored. The update is compare-and-set on the observed hash and
 * `updatedAt`, and the audit row lands in the same batch.
 */
export async function regenerateGiftCardCodeForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  options: GiftCardMutationOptions = {}
): Promise<GiftCardIssuedDTO> {
  const card = await getGiftCardRow(db, storeId, id);
  const code = generateGiftCardCode();
  const codeHash = await hashGiftCardCode(code, storeId);
  const codeLast4 = normalizeGiftCardCode(code).slice(-4);
  const codeCiphertext = await encryptGiftCardCodeIfConfigured(
    code,
    options.encryptionKey
  );
  const now = new Date();
  const auditId = newId(ID_PREFIX.auditLog);

  const results = await db.batch([
    db
      .update(giftCard)
      .set({ codeHash, codeLast4, codeCiphertext, updatedAt: now })
      .where(
        and(
          eq(giftCard.storeId, storeId),
          eq(giftCard.id, id),
          eq(giftCard.codeHash, card.codeHash),
          eq(giftCard.updatedAt, card.updatedAt),
          isNull(giftCard.deletedAt)
        )
      )
      .returning({ id: giftCard.id }),
    // Must stay immediately after the guarded update: `changes()` is its
    // result, so a lost CAS inserts no audit row at all.
    insertGiftCardAuditIfPreviousChanged(
      db,
      giftCardAuditValues(
        auditId,
        storeId,
        id,
        "regenerate-code",
        options.actorId
      )
    ),
    insertGiftCardOutboxIfPreviousChanged(db, {
      storeId,
      eventType: "gift_card.code_regenerated",
      aggregateId: id,
      payload: {
        gift_card_id: id,
        code_last4: codeLast4,
        previous_code_last4: card.codeLast4,
      },
    }),
  ]);

  const updatedRows =
    (results[0] as unknown as Array<{ id: string }> | undefined) ?? [];
  if (updatedRows.length === 0) {
    throw new CommerceError(
      "conflict",
      "Gift card changed concurrently; retry the operation",
      "gift_card_conflict"
    );
  }

  const updatedCard = { ...card, codeHash, codeLast4, codeCiphertext, updatedAt: now };
  return {
    giftCard: toGiftCardDTO(updatedCard, {
      revealAvailable: await isRevealable(updatedCard, options),
    }),
    code,
  };
}

/**
 * Decrypts the stored code when `GIFT_CARD_ENCRYPTION_KEY` is configured and
 * the card was issued with it. Every successful reveal is audited.
 */
export async function revealGiftCardCodeForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  options: GiftCardMutationOptions = {}
): Promise<GiftCardRevealedDTO> {
  const previousEncryptionKeys = options.previousEncryptionKeys ?? [];
  if (!options.encryptionKey && previousEncryptionKeys.length === 0) {
    throw new CommerceError(
      "not_allowed",
      "GIFT_CARD_ENCRYPTION_KEY is not configured",
      "gift_card_reveal_unavailable"
    );
  }
  const card = await getGiftCardRow(db, storeId, id);
  if (!card.codeCiphertext) {
    throw new CommerceError(
      "not_allowed",
      "Gift card code was not stored with encryption and cannot be revealed",
      "gift_card_reveal_unavailable"
    );
  }

  const normalized = await decryptGiftCardCode(
    card.codeCiphertext,
    options.encryptionKey ?? "",
    previousEncryptionKeys
  );
  await db.insert(auditLog).values(
    giftCardAuditValues(
      newId(ID_PREFIX.auditLog),
      storeId,
      id,
      "reveal",
      options.actorId
    )
  );

  return {
    giftCard: toGiftCardDTO(card, { revealAvailable: true }),
    // Present the canonical dashed form at the response boundary.
    code: formatGiftCardCode(normalized),
  };
}
