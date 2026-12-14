import {
  CommerceError,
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
} from "@edgecart/commerce-core";
import { errorMatchesConstraint } from "@edgecart/commerce-core";
import type { Metadata } from "@edgecart/contract";
import { and, eq, isNull, sql } from "drizzle-orm";

export type GiftCardTransactionType = GiftCardTransactionRow["type"];

export interface ApplyGiftCardLedgerInput {
  storeId: string;
  giftCardId: string;
  type: GiftCardTransactionType;
  /** Signed minor units: negative debits, positive credits. */
  amount: number;
  /**
   * When set, a retry with the same key replays the original row instead of
   * moving the balance again.
   */
  idempotencyKey?: string | null;
  orderId?: string | null;
  paymentId?: string | null;
  /** When set, the card currency must match (prevents cross-currency spend). */
  currencyCode?: string | null;
  metadata?: Metadata | null;
}

export interface GiftCardLedgerResult {
  id: string;
  giftCardId: string;
  type: GiftCardTransactionType;
  amount: number;
  balanceAfter: number;
  /** True when an idempotency key replayed an existing transaction. */
  replayed: boolean;
}

export interface GiftCardBalance {
  id: string;
  balance: number;
  initialAmount: number;
  currencyCode: string;
  status: GiftCardRow["status"];
  expiresAt: Date | null;
}

/**
 * Canonical form used for hashing and uniqueness: no spaces or dashes,
 * uppercase. Lookup always normalizes, so users may type any casing/spacing.
 */
export function normalizeGiftCardCode(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** Generates a 16-character code in `XXXX-XXXX-XXXX-XXXX` form. */
export function generateGiftCardCode(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length])
    .join("")
    .match(/.{4}/g)!
    .join("-");
}

/**
 * Stable, per-store hash of the normalized code. Hashing with the store id
 * means the same code in two stores produces unrelated digests, and the
 * plaintext is never persisted.
 */
export async function hashGiftCardCode(
  code: string,
  storeId: string
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${storeId}:${normalizeGiftCardCode(code)}`)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function bytesToBase64(bytes: Uint8Array<ArrayBufferLike>): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function importGiftCardEncryptionKey(secret: string): Promise<CryptoKey> {
  // Derive a fixed-length AES key from the configured secret so operators may
  // supply any sufficiently random string.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Synchronous fingerprint of a secret used as the key id in the v2 ciphertext
 * envelope. It is not key material; it lets decryption pick the right key
 * after rotation and lets reads predict revealability without deriving AES.
 */
export function giftCardKeyId(secret: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let index = 0; index < secret.length; index += 1) {
    const code = secret.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")
  );
}

/** Parses the comma-separated `GIFT_CARD_ENCRYPTION_KEY_PREVIOUS` value. */
export function parseGiftCardPreviousKeys(
  value: string | null | undefined
): string[] {
  if (!value) {
    return [];
  }
  return Array.from(
    new Set(
      value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    )
  );
}

function giftCardDecryptionSecrets(
  secret: string | null | undefined,
  previousKeys: readonly string[] = []
): string[] {
  return Array.from(
    new Set(
      [secret ?? "", ...previousKeys].filter((entry) => entry.length > 0)
    )
  );
}

/**
 * Encrypts a normalized code as `v2.<keyId>.<iv>.<ciphertext>` (AES-GCM,
 * base64). The key id lets decryption select the current or a previous key
 * after rotation.
 */
export async function encryptGiftCardCode(
  code: string,
  secret: string
): Promise<string> {
  const key = await importGiftCardEncryptionKey(secret);
  const iv: Uint8Array<ArrayBuffer> = crypto.getRandomValues(
    new Uint8Array(12)
  );
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(normalizeGiftCardCode(code))
  );
  return `v2.${giftCardKeyId(secret)}.${bytesToBase64(iv)}.${bytesToBase64(
    new Uint8Array(ciphertext)
  )}`;
}

async function decryptWithSecret(
  ivPart: string,
  ciphertextPart: string,
  secret: string
): Promise<string | null> {
  try {
    const key = await importGiftCardEncryptionKey(secret);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(ivPart) },
      key,
      base64ToBytes(ciphertextPart)
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}

/**
 * Decrypts a v2 (key-id envelope) or legacy v1 ciphertext. v2 selects the
 * matching key id from the current/previous keyring; v1 tries each configured
 * key in order because it carries no key id.
 */
export async function decryptGiftCardCode(
  payload: string,
  secret: string,
  previousKeys: readonly string[] = []
): Promise<string> {
  const parts = payload.split(".");
  const secrets = giftCardDecryptionSecrets(secret, previousKeys);

  if (parts[0] === "v2") {
    const [, keyId, ivPart, ciphertextPart] = parts;
    if (!keyId || !ivPart || !ciphertextPart) {
      throw new CommerceError(
        "invalid_data",
        "Unsupported gift card ciphertext"
      );
    }
    const matching = secrets.find((entry) => giftCardKeyId(entry) === keyId);
    if (!matching) {
      throw new CommerceError(
        "invalid_data",
        "Gift card code was encrypted with an unknown key; configure GIFT_CARD_ENCRYPTION_KEY_PREVIOUS",
        "gift_card_key_mismatch"
      );
    }
    const plaintext = await decryptWithSecret(ivPart, ciphertextPart, matching);
    if (plaintext === null) {
      throw new CommerceError(
        "invalid_data",
        "Unable to decrypt gift card code",
        "gift_card_key_mismatch"
      );
    }
    return plaintext;
  }

  if (parts[0] === "v1") {
    const [, ivPart, ciphertextPart] = parts;
    if (!ivPart || !ciphertextPart) {
      throw new CommerceError(
        "invalid_data",
        "Unsupported gift card ciphertext"
      );
    }
    for (const candidate of secrets) {
      const plaintext = await decryptWithSecret(
        ivPart,
        ciphertextPart,
        candidate
      );
      if (plaintext !== null) {
        return plaintext;
      }
    }
    throw new CommerceError(
      "invalid_data",
      "Unable to decrypt gift card code with the configured key",
      "gift_card_key_mismatch"
    );
  }

  throw new CommerceError("invalid_data", "Unsupported gift card ciphertext");
}

/**
 * Synchronous revealability check for a stored ciphertext envelope against a
 * keyring (current key plus rotation predecessors). Legacy v1 ciphertexts are
 * revealable whenever any key is configured.
 */
export function canDecryptGiftCardCiphertext(
  ciphertext: string | null | undefined,
  secret: string | null | undefined,
  previousKeys: readonly string[] = []
): boolean {
  if (!ciphertext) {
    return false;
  }
  const secrets = giftCardDecryptionSecrets(secret, previousKeys);
  if (secrets.length === 0) {
    return false;
  }
  const parts = ciphertext.split(".");
  if (parts[0] === "v1") {
    return true;
  }
  if (parts[0] === "v2" && parts.length === 4 && parts[1]) {
    const keyId = parts[1];
    return secrets.some((entry) => giftCardKeyId(entry) === keyId);
  }
  return false;
}

/**
 * Async variant that also validates legacy v1 ciphertexts by attempting a
 * decrypt with the keyring, avoiding a false-positive reveal capability when
 * no configured key matches.
 */
export async function canDecryptGiftCardCiphertextAsync(
  ciphertext: string | null | undefined,
  secret: string | null | undefined,
  previousKeys: readonly string[] = []
): Promise<boolean> {
  if (!canDecryptGiftCardCiphertext(ciphertext, secret, previousKeys)) {
    return false;
  }
  if (!ciphertext || !ciphertext.startsWith("v1.")) {
    return true;
  }
  try {
    await decryptGiftCardCode(ciphertext, secret ?? "", previousKeys);
    return true;
  } catch {
    return false;
  }
}

/**
 * Encrypts the code only when an encryption secret is configured; otherwise
 * returns null so the database keeps the hash-only representation.
 */
export async function encryptGiftCardCodeIfConfigured(
  code: string,
  secret?: string | null
): Promise<string | null> {
  if (!secret) {
    return null;
  }
  return await encryptGiftCardCode(code, secret);
}

/** Loads a live (non-deleted) card or raises `not_found`. */
export async function getGiftCardRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<GiftCardRow> {
  const [row] = await db
    .select()
    .from(giftCard)
    .where(
      and(
        eq(giftCard.storeId, storeId),
        eq(giftCard.id, id),
        isNull(giftCard.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Gift card not found");
  }
  return row;
}

/** Rejects disabled or expired cards; shared by lookup and redemption. */
export function assertGiftCardUsable(
  card: GiftCardRow,
  now: number = Date.now()
): void {
  if (card.status !== "active") {
    throw new CommerceError("invalid_data", "Gift card is disabled");
  }
  if (card.expiresAt && card.expiresAt.getTime() <= now) {
    throw new CommerceError("invalid_data", "gift_card_expired");
  }
}

/**
 * Normalizes and hashes the presented code, then returns the live card after
 * checking status and expiry. Unknown codes are indistinguishable from
 * deleted ones.
 */
export async function findGiftCardByCode(
  db: CommerceDatabase,
  storeId: string,
  code: string
): Promise<GiftCardRow> {
  const normalized = normalizeGiftCardCode(code);
  if (!normalized) {
    throw new CommerceError("invalid_data", "Gift card code is required");
  }

  const codeHash = await hashGiftCardCode(normalized, storeId);
  const [row] = await db
    .select()
    .from(giftCard)
    .where(
      and(
        eq(giftCard.storeId, storeId),
        eq(giftCard.codeHash, codeHash),
        isNull(giftCard.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Gift card not found");
  }
  assertGiftCardUsable(row);
  return row;
}

export async function getGiftCardBalance(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<GiftCardBalance> {
  const card = await getGiftCardRow(db, storeId, id);
  return {
    id: card.id,
    balance: card.balance,
    initialAmount: card.initialAmount,
    currencyCode: card.currencyCode,
    status: card.status,
    expiresAt: card.expiresAt,
  };
}

function assertLedgerAmount(
  type: GiftCardTransactionType,
  amount: number
): void {
  if (!Number.isInteger(amount)) {
    throw new CommerceError("invalid_data", "Gift card amount must be an integer");
  }
  if (type === "issue" && amount <= 0) {
    throw new CommerceError("invalid_data", "Issue amount must be positive");
  }
  if (type === "redeem" && amount >= 0) {
    throw new CommerceError("invalid_data", "Redeem amount must be negative");
  }
  if (type === "refund" && amount <= 0) {
    throw new CommerceError("invalid_data", "Refund amount must be positive");
  }
  if (type === "adjust" && amount === 0) {
    throw new CommerceError("invalid_data", "Adjustment amount must be non-zero");
  }
  if (type === "disable" && amount !== 0) {
    throw new CommerceError("invalid_data", "Disable entries must have a zero amount");
  }
  if ((type === "enable" || type === "extend_expiry") && amount !== 0) {
    throw new CommerceError(
      "invalid_data",
      "Enable and expiry entries must have a zero amount"
    );
  }
}

function replayResult(row: GiftCardTransactionRow): GiftCardLedgerResult {
  return {
    id: row.id,
    giftCardId: row.giftCardId,
    type: row.type,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    replayed: true,
  };
}

async function findTransactionByIdempotencyKey(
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

function assertReplayMatches(
  row: GiftCardTransactionRow,
  input: ApplyGiftCardLedgerInput
): void {
  if (
    row.giftCardId !== input.giftCardId ||
    row.type !== input.type ||
    row.amount !== input.amount
  ) {
    throw new CommerceError(
      "conflict",
      "Idempotency key was already used for a different gift card operation"
    );
  }
}

function giftCardConstraintError<T>(error: T): CommerceError | null {
  if (errorMatchesConstraint(error, "gift_card_balance_mismatch")) {
    return new CommerceError(
      "invalid_data",
      "Gift card balance changed concurrently; retry the operation",
      "gift_card_conflict"
    );
  }
  if (errorMatchesConstraint(error, "gift_card_balance_negative")) {
    return new CommerceError(
      "invalid_data",
      "Gift card balance is insufficient",
      "gift_card_insufficient_balance"
    );
  }
  return null;
}

/**
 * Applies one signed movement to a card and records the ledger row in the
 * same D1 batch.
 *
 * The UPDATE is guarded on the observed balance, status and expiry, and the
 * ledger row is inserted with `INSERT ... SELECT ... WHERE changes() = 1`.
 * Without that second guard a lost CAS race would still insert a ledger row
 * whose `balance_after` coincidentally equals the winner's post-state (the
 * 0043 trigger would pass), silently reporting success without moving money.
 * The batch results are checked after commit too, so a zero-row update throws
 * `conflict` instead of being reported as success.
 */
export async function applyGiftCardLedger(
  db: CommerceDatabase,
  input: ApplyGiftCardLedgerInput
): Promise<GiftCardLedgerResult> {
  assertLedgerAmount(input.type, input.amount);

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await findTransactionByIdempotencyKey(
      db,
      input.storeId,
      idempotencyKey
    );
    if (existing) {
      assertReplayMatches(existing, input);
      return replayResult(existing);
    }
  }

  const card = await getGiftCardRow(db, input.storeId, input.giftCardId);
  assertGiftCardUsable(card);

  if (input.currencyCode && input.currencyCode !== card.currencyCode) {
    throw new CommerceError("invalid_data", "Gift card currency mismatch");
  }

  const nextBalance = card.balance + input.amount;
  if (nextBalance < 0) {
    throw new CommerceError("invalid_data", "Gift card balance is insufficient");
  }

  const id = newId(ID_PREFIX.giftCardTransaction);
  const now = new Date();
  const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null;

  try {
    const [updateResult, insertResult] = await db.batch([
      db
        .update(giftCard)
        .set({
          balance: sql`${giftCard.balance} + ${input.amount}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(giftCard.storeId, input.storeId),
            eq(giftCard.id, input.giftCardId),
            eq(giftCard.status, "active"),
            isNull(giftCard.deletedAt),
            sql`${giftCard.balance} = ${card.balance}`,
            sql`${giftCard.balance} + ${input.amount} >= 0`,
            sql`(${giftCard.expiresAt} is null or ${giftCard.expiresAt} > ${now.getTime()})`
          )
        ),
      // Only write the ledger row when the guarded UPDATE actually matched.
      // A plain insert would pass the 0043 consistency trigger whenever the
      // loser's computed balance_after equals the winner's post-state.
      // The SELECT must list columns in table order (drizzle omits no columns).
      db.insert(giftCardTransaction).select(sql`
        SELECT
          ${id}, ${input.storeId}, ${input.giftCardId},
          ${input.orderId ?? null}, ${input.paymentId ?? null},
          ${input.type}, ${input.amount}, ${nextBalance},
          ${idempotencyKey}, ${metadataJson},
          (unixepoch() * 1000)
        WHERE changes() = 1
      `),
    ]);

    if ((insertResult.meta.changes ?? 0) !== 1) {
      // The guard matched no row (concurrent movement, disable or expiry).
      if (idempotencyKey) {
        const existing = await findTransactionByIdempotencyKey(
          db,
          input.storeId,
          idempotencyKey
        );
        if (existing) {
          assertReplayMatches(existing, input);
          return replayResult(existing);
        }
      }
      throw new CommerceError(
        "conflict",
        "Gift card balance changed concurrently; retry the operation",
        "gift_card_conflict"
      );
    }

    if ((updateResult.meta.changes ?? 0) !== 1) {
      // Unreachable when changes() follows the UPDATE, but never report a
      // balance movement that did not go through the ledger as success.
      throw new CommerceError(
        "unexpected_state",
        "Gift card ledger guard failed after committing a balance update",
        "gift_card_guard_failed"
      );
    }
  } catch (error) {
    const constraint = giftCardConstraintError(error);
    if (constraint) {
      throw constraint;
    }
    if (idempotencyKey && isUniqueViolation(error)) {
      // A concurrent request with the same key won the race; replay it.
      const existing = await findTransactionByIdempotencyKey(
        db,
        input.storeId,
        idempotencyKey
      );
      if (existing) {
        assertReplayMatches(existing, input);
        return replayResult(existing);
      }
    }
    throw error;
  }

  return {
    id,
    giftCardId: input.giftCardId,
    type: input.type,
    amount: input.amount,
    balanceAfter: nextBalance,
    replayed: false,
  };
}
