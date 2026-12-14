import {
  CommerceError,
  errorMatchesConstraint,
  giftCard,
  giftCardTransaction,
  ID_PREFIX,
  isUniqueViolation,
  newId,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  GiftCardRow,
  GiftCardTransactionRow,
  ListParams,
} from "@edgecart/commerce-core";
import { recordAuditLog } from "@edgecart/commerce-observability";
import type {
  CreateGiftCardRequest,
  GiftCardDTO,
  GiftCardDetailDTO,
  GiftCardIssuedDTO,
  GiftCardRevealedDTO,
  GiftCardStatus,
  GiftCardTransactionDTO,
} from "@edgecart/contract";
import { and, asc, count, desc, eq, isNull } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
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
}

export interface GiftCardMutationOptions extends GiftCardIssueOptions {
  /** Better Auth user id used by the audit trail. */
  actorId?: string | null;
}

export interface GiftCardListResult {
  giftCards: GiftCardDTO[];
  count: number;
}

export function toGiftCardDTO(row: GiftCardRow): GiftCardDTO {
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

function normalizeCurrency(value: string): string {
  const currencyCode = value.trim().toLowerCase();
  if (!currencyCode) {
    throw new CommerceError("invalid_data", "currencyCode is required");
  }
  return currencyCode;
}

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
  options: GiftCardIssueOptions
): Promise<GiftCardIssuedDTO> {
  if (row.type !== "issue") {
    throw new CommerceError(
      "conflict",
      "Idempotency key was already used for a different gift card operation"
    );
  }
  const card = await getGiftCardRow(db, storeId, row.giftCardId);
  const code =
    card.codeCiphertext && options.encryptionKey
      ? await decryptGiftCardCode(card.codeCiphertext, options.encryptionKey)
      : null;
  return { giftCard: toGiftCardDTO(card), code };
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
  const currencyCode = normalizeCurrency(input.currencyCode);
  const expiresAt = parseExpiry(input.expiresAt);
  const idempotencyKey = input.idempotencyKey?.trim() || null;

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

  if (idempotencyKey) {
    const existing = await findIssueByKey(db, storeId, idempotencyKey);
    if (existing) {
      return await replayIssuedCard(db, storeId, existing, options);
    }
  }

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
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      if (idempotencyKey) {
        const existing = await findIssueByKey(db, storeId, idempotencyKey);
        if (existing) {
          return await replayIssuedCard(db, storeId, existing, options);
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
          return { giftCard: toGiftCardDTO(existing), code: null };
        }
      }
      if (errorMatchesConstraint(error, "uq_gift_card_code")) {
        throw new CommerceError(
          "conflict",
          "Gift card code collision; retry the request"
        );
      }
    }
    throw error;
  }

  const card = await getGiftCardRow(db, storeId, id);
  return { giftCard: toGiftCardDTO(card), code };
}

export async function listGiftCardsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { status?: GiftCardStatus; customerId?: string } = {}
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

  return { giftCards: rows.map(toGiftCardDTO), count: Number(value) };
}

export async function getGiftCardForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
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
    ...toGiftCardDTO(card),
    transactions: transactions.map(toGiftCardTransactionDTO),
  };
}

/**
 * Disables a card without touching its balance. The zero-amount `disable`
 * ledger row is written once; repeated calls return the already-disabled card.
 */
export async function disableGiftCardForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<GiftCardDTO> {
  const card = await getGiftCardRow(db, storeId, id);
  if (card.status === "disabled") {
    return toGiftCardDTO(card);
  }

  const now = new Date();
  try {
    await db.batch([
      db
        .update(giftCard)
        .set({ status: "disabled", updatedAt: now })
        .where(
          and(
            eq(giftCard.storeId, storeId),
            eq(giftCard.id, id),
            isNull(giftCard.deletedAt)
          )
        ),
      db.insert(giftCardTransaction).values({
        id: newId(ID_PREFIX.giftCardTransaction),
        storeId,
        giftCardId: id,
        type: "disable",
        amount: 0,
        balanceAfter: card.balance,
        idempotencyKey: `disable:${id}`,
      }),
    ]);
  } catch (error) {
    const duplicateDisable =
      isUniqueViolation(error) &&
      (errorMatchesConstraint(error, "uq_gift_card_tx_idem") ||
        errorMatchesConstraint(
          error,
          "gift_card_transaction.idempotency_key"
        ));
    if (!duplicateDisable) {
      throw error;
    }
    // Another request disabled the card between the read and the batch.
  }

  const updated = await getGiftCardRow(db, storeId, id);
  return toGiftCardDTO(updated);
}

async function auditGiftCardCodeAction(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  action: "regenerate_code" | "reveal_code",
  actorId?: string | null
): Promise<void> {
  await recordAuditLog(db, {
    storeId,
    actorId: actorId ?? null,
    actorType: actorId ? "user" : "system",
    method: "POST",
    path: `/api/gift-cards/${id}/${action === "reveal_code" ? "reveal" : "regenerate-code"}`,
    resource: "gift_card",
    resourceId: id,
    statusCode: 200,
    metadata: { action },
  });
}

/**
 * Rotates the code immediately: the old code stops resolving because only the
 * new hash is stored. The new plaintext is returned once.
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

  await db
    .update(giftCard)
    .set({ codeHash, codeLast4, codeCiphertext, updatedAt: now })
    .where(
      and(
        eq(giftCard.storeId, storeId),
        eq(giftCard.id, id),
        isNull(giftCard.deletedAt)
      )
    );

  await auditGiftCardCodeAction(
    db,
    storeId,
    id,
    "regenerate_code",
    options.actorId
  );

  return {
    giftCard: toGiftCardDTO({
      ...card,
      codeHash,
      codeLast4,
      codeCiphertext,
      updatedAt: now,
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
  if (!options.encryptionKey) {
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

  const code = await decryptGiftCardCode(
    card.codeCiphertext,
    options.encryptionKey
  );
  await auditGiftCardCodeAction(db, storeId, id, "reveal_code", options.actorId);
  return { giftCard: toGiftCardDTO(card), code };
}
