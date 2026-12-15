import {
  CommerceError,
  giftCard,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  GiftCardRow,
  GiftCardTransactionRow,
} from "@edgecart/commerce-core";
import { and, eq, isNull } from "drizzle-orm";

export type GiftCardTransactionType = GiftCardTransactionRow["type"];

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
 * Revealability check for a stored ciphertext envelope against a keyring
 * (current key plus rotation predecessors). v2 envelopes can be matched by key
 * id; legacy v1 envelopes carry no key id, so they are probed with the
 * configured keyring instead of being assumed revealable whenever any key is
 * set.
 */
export async function canDecryptGiftCardCiphertextAsync(
  ciphertext: string | null | undefined,
  secret: string | null | undefined,
  previousKeys: readonly string[] = []
): Promise<boolean> {
  if (!ciphertext) {
    return false;
  }
  const secrets = giftCardDecryptionSecrets(secret, previousKeys);
  if (secrets.length === 0) {
    return false;
  }
  const parts = ciphertext.split(".");
  if (parts[0] === "v1") {
    try {
      await decryptGiftCardCode(ciphertext, secret ?? "", previousKeys);
      return true;
    } catch {
      return false;
    }
  }
  if (parts[0] === "v2" && parts.length === 4 && parts[1]) {
    const keyId = parts[1];
    return secrets.some((entry) => giftCardKeyId(entry) === keyId);
  }
  return false;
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
