import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import app from "../../apps/edgecart/src/server/app.ts";
import {
  auditLog,
  canDecryptGiftCardCiphertextAsync,
  cart,
  createGiftCardForStore,
  currency,
  customer,
  decryptGiftCardCode,
  disableGiftCardForStore,
  enableGiftCardForStore,
  encryptGiftCardCode,
  extendGiftCardExpiryForStore,
  findGiftCardByCode,
  generateGiftCardCode,
  getGiftCardForStore,
  giftCard,
  giftCardKeyId,
  giftCardTransaction,
  listGiftCardsForStore,
  MAX_GIFT_CARD_AMOUNT,
  normalizeGiftCardCode,
  order,
  orderLineItem,
  parseGiftCardPreviousKeys,
  parseListParams,
  regenerateGiftCardCodeForStore,
  revealGiftCardCodeForStore,
  store,
  storeCurrency,
} from "../../packages/commerce/src/index.ts";
import type { CommerceDatabase } from "../../packages/commerce/src/index.ts";
import { applyGiftCardLedger } from "./gift-card-ledger-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const ENCRYPTION_KEY = "test-secret";

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
});

function last4(code: string): string {
  return normalizeGiftCardCode(code).slice(-4);
}

async function encryptLegacyV1(code: string, secret: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );
  const key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(normalizeGiftCardCode(code))
  );
  const toBase64 = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes));
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

test("issues a card, returns the code once, and records the opening ledger row", async () => {
  const created = await createGiftCardForStore(db, storeId, {
    amount: 5000,
    currencyCode: "usd",
  });

  expect(created.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
  expect(created.giftCard.codeLast4).toBe(last4(created.code!));
  expect(created.giftCard.initialAmount).toBe(5000);
  expect(created.giftCard.balance).toBe(5000);
  expect(created.giftCard.status).toBe("active");
  expect(created.giftCard.revealAvailable).toBe(false);

  const read = await getGiftCardForStore(
    db,
    storeId,
    created.giftCard.id
  );
  expect(read.codeLast4).toBe(created.giftCard.codeLast4);
  expect(read.transactions).toHaveLength(1);
  expect(read.transactions[0]).toMatchObject({
    type: "issue",
    amount: 5000,
    balanceAfter: 5000,
  });

  // The DTO and the response body never contain the hash or ciphertext.
  const serialized = JSON.stringify(read);
  expect(serialized).not.toContain("codeHash");
  expect(serialized).not.toContain("codeCiphertext");
  expect(read).not.toHaveProperty("codeHash");

  const [row] = await db.select().from(giftCard);
  expect(row.codeHash).not.toBe(created.code);
  expect(row.codeHash).toHaveLength(64);
  expect(row.codeCiphertext).toBeNull();
});

test("rejects non-positive and non-integer amounts", async () => {
  await expect(
    createGiftCardForStore(db, storeId, { amount: 0, currencyCode: "usd" })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createGiftCardForStore(db, storeId, { amount: -1, currencyCode: "usd" })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100.5,
      currencyCode: "usd",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: MAX_GIFT_CARD_AMOUNT + 1,
      currencyCode: "usd",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
});

test("rejects unsupported and store-disabled currencies", async () => {
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "zzz",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "US",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await db.insert(currency).values({
    code: "eur",
    symbol: "€",
    symbolNative: "€",
    name: "Euro",
    decimalDigits: 2,
  } as never);
  await db.insert(storeCurrency).values({
    id: "stcur_eur",
    storeId,
    currencyCode: "eur",
    isDefault: true,
  } as never);

  // The store now has an explicit supported list, so USD is disabled.
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const created = await createGiftCardForStore(db, storeId, {
    amount: 100,
    currencyCode: "EUR",
  });
  expect(created.giftCard.currencyCode).toBe("eur");
});

test("validates customer, order and line item references", async () => {
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
      customerId: "cus_missing",
    })
  ).rejects.toMatchObject({ type: "not_found" });

  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
      orderId: "ord_missing",
      lineItemId: "item_missing",
      sequence: 0,
    })
  ).rejects.toMatchObject({ type: "not_found" });

  await db.insert(customer).values({
    id: "cus_ok",
    storeId,
    email: "buyer@example.com",
  } as never);
  const withCustomer = await createGiftCardForStore(db, storeId, {
    amount: 100,
    currencyCode: "usd",
    customerId: "cus_ok",
  });
  expect(withCustomer.giftCard.customerId).toBe("cus_ok");

  await db.insert(cart).values({
    id: "cart_ref",
    storeId,
    currencyCode: "usd",
  } as never);
  await db.insert(order).values({
    id: "ord_ref",
    storeId,
    cartId: "cart_ref",
    displayId: 1,
    currencyCode: "usd",
    email: "buyer@example.com",
  } as never);
  await db.insert(orderLineItem).values({
    id: "item_ref",
    storeId,
    orderId: "ord_ref",
    title: "Gift card",
    quantity: 1,
    unitPrice: 1000,
    requiresShipping: false,
  } as never);

  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
      orderId: "ord_ref",
      lineItemId: "item_wrong",
      sequence: 0,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const linked = await createGiftCardForStore(db, storeId, {
    amount: 100,
    currencyCode: "usd",
    orderId: "ord_ref",
    lineItemId: "item_ref",
    sequence: 0,
  });
  expect(linked.giftCard.orderId).toBe("ord_ref");
  await createGiftCardForStore(db, storeId, {
    amount: 100,
    currencyCode: "usd",
  });
  const forOrder = await listGiftCardsForStore(
    db,
    storeId,
    parseListParams({ limit: "20" }),
    { orderId: "ord_ref" }
  );
  expect(forOrder.count).toBe(1);
  expect(forOrder.giftCards.map((card) => card.id)).toEqual([
    linked.giftCard.id,
  ]);
});

test("replays an issuance idempotency key without issuing twice", async () => {
  const input = {
    amount: 1000,
    currencyCode: "usd",
    idempotencyKey: "issue-once",
  };
  const first = await createGiftCardForStore(db, storeId, input, {
    encryptionKey: ENCRYPTION_KEY,
  });
  const replay = await createGiftCardForStore(db, storeId, input, {
    encryptionKey: ENCRYPTION_KEY,
  });

  expect(replay.giftCard.id).toBe(first.giftCard.id);
  expect(normalizeGiftCardCode(replay.code!)).toBe(
    normalizeGiftCardCode(first.code!)
  );

  const rows = await db.select().from(giftCardTransaction);
  expect(
    rows.filter((row) => row.idempotencyKey === "issue-once")
  ).toHaveLength(1);
});

test("rejects an idempotency key reused with a different payload", async () => {
  const first = await createGiftCardForStore(db, storeId, {
    amount: 1000,
    currencyCode: "usd",
    idempotencyKey: "mismatch-key",
  });
  expect(first.giftCard.initialAmount).toBe(1000);

  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 2000,
      currencyCode: "usd",
      idempotencyKey: "mismatch-key",
    })
  ).rejects.toMatchObject({
    type: "conflict",
    code: "idempotency_key_reuse",
  });

  const cards = await db.select().from(giftCard);
  expect(cards).toHaveLength(1);

  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 1000,
      currencyCode: "usd",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      idempotencyKey: "mismatch-key",
    })
  ).rejects.toMatchObject({
    type: "conflict",
    code: "idempotency_key_reuse",
  });
});

test("rejects the reserved internal idempotency prefix", async () => {
  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 1000,
      currencyCode: "usd",
      idempotencyKey: "internal:hand-rolled",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
});

test("disables a card, keeps the balance, and writes one disable entry", async () => {
  const created = await createGiftCardForStore(db, storeId, {
    amount: 5000,
    currencyCode: "usd",
  });

  const disabled = await disableGiftCardForStore(
    db,
    storeId,
    created.giftCard.id
  );
  expect(disabled.status).toBe("disabled");
  expect(disabled.balance).toBe(5000);

  // Repeated disables are idempotent and do not append ledger rows.
  await disableGiftCardForStore(db, storeId, created.giftCard.id);

  const read = await getGiftCardForStore(db, storeId, created.giftCard.id);
  expect(read.transactions.filter((row) => row.type === "disable")).toHaveLength(
    1
  );

  await expect(
    findGiftCardByCode(db, storeId, created.code!)
  ).rejects.toMatchObject({ type: "invalid_data" });
});

test("regenerates the code and invalidates the old one", async () => {
  const created = await createGiftCardForStore(db, storeId, {
    amount: 1000,
    currencyCode: "usd",
  });
  const regenerated = await regenerateGiftCardCodeForStore(
    db,
    storeId,
    created.giftCard.id
  );

  expect(regenerated.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
  expect(regenerated.giftCard.codeLast4).toBe(last4(regenerated.code!));
  expect(regenerated.giftCard.codeLast4).not.toBe(
    created.giftCard.codeLast4
  );

  await expect(
    findGiftCardByCode(db, storeId, created.code!)
  ).rejects.toMatchObject({ type: "not_found" });
  const found = await findGiftCardByCode(db, storeId, regenerated.code!);
  expect(found.id).toBe(created.giftCard.id);

  const audits = await db.select().from(auditLog);
  expect(
    audits.some(
      (row) =>
        row.resource === "gift-cards" &&
        row.resourceId === created.giftCard.id &&
        row.metadata?.action === "regenerate-code"
    )
  ).toBe(true);
});

test("reveals the code only when encryption is configured, and audits it", async () => {
  const encrypted = await createGiftCardForStore(
    db,
    storeId,
    { amount: 1000, currencyCode: "usd" },
    { encryptionKey: ENCRYPTION_KEY }
  );
  expect(encrypted.giftCard.revealAvailable).toBe(true);

  // Without a configured key the reveal fails closed.
  await expect(
    revealGiftCardCodeForStore(db, storeId, encrypted.giftCard.id)
  ).rejects.toMatchObject({
    type: "not_allowed",
    code: "gift_card_reveal_unavailable",
  });

  const revealed = await revealGiftCardCodeForStore(
    db,
    storeId,
    encrypted.giftCard.id,
    { encryptionKey: ENCRYPTION_KEY, actorId: "usr_test" }
  );
  expect(revealed.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
  expect(normalizeGiftCardCode(revealed.code)).toBe(
    normalizeGiftCardCode(encrypted.code!)
  );
  expect(revealed.giftCard.codeLast4).toBe(encrypted.giftCard.codeLast4);

  const audits = await db.select().from(auditLog);
  expect(
    audits.some(
      (row) =>
        row.resource === "gift-cards" &&
        row.resourceId === encrypted.giftCard.id &&
        row.metadata?.action === "reveal" &&
        row.actorId === "usr_test"
    )
  ).toBe(true);

  // Reads expose the capability without exposing the ciphertext.
  const withKey = await getGiftCardForStore(
    db,
    storeId,
    encrypted.giftCard.id,
    { encryptionKey: ENCRYPTION_KEY }
  );
  expect(withKey.revealAvailable).toBe(true);
  const withoutKey = await getGiftCardForStore(
    db,
    storeId,
    encrypted.giftCard.id
  );
  expect(withoutKey.revealAvailable).toBe(false);

  // A hash-only card cannot be revealed even when a key is configured.
  const hashOnly = await createGiftCardForStore(db, storeId, {
    amount: 500,
    currencyCode: "usd",
  });
  expect(hashOnly.giftCard.revealAvailable).toBe(false);
  await expect(
    revealGiftCardCodeForStore(db, storeId, hashOnly.giftCard.id, {
      encryptionKey: ENCRYPTION_KEY,
    })
  ).rejects.toMatchObject({
    type: "not_allowed",
    code: "gift_card_reveal_unavailable",
  });
});

test("enables a disabled card with ledger and audit entries and allows redeeming again", async () => {
  const created = await createGiftCardForStore(db, storeId, {
    amount: 5_000,
    currencyCode: "usd",
  });
  await disableGiftCardForStore(db, storeId, created.giftCard.id);

  await expect(
    findGiftCardByCode(db, storeId, created.code!)
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: created.giftCard.id,
      type: "redeem",
      amount: -100,
      idempotencyKey: "disabled-redeem",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const enabled = await enableGiftCardForStore(
    db,
    storeId,
    created.giftCard.id,
    { actorId: "usr_enable" }
  );
  expect(enabled.status).toBe("active");
  expect(enabled.balance).toBe(5_000);

  // Repeated enable is an idempotent no-op.
  await enableGiftCardForStore(db, storeId, created.giftCard.id, {
    actorId: "usr_enable",
  });

  const read = await getGiftCardForStore(db, storeId, created.giftCard.id);
  expect(
    read.transactions.filter((row) => row.type === "enable")
  ).toHaveLength(1);
  const audits = await db.select().from(auditLog);
  expect(
    audits.some(
      (row) =>
        row.resource === "gift-cards" &&
        row.resourceId === created.giftCard.id &&
        row.metadata?.action === "enable" &&
        row.actorId === "usr_enable"
    )
  ).toBe(true);

  const found = await findGiftCardByCode(db, storeId, created.code!);
  expect(found.id).toBe(created.giftCard.id);
  const redeemed = await applyGiftCardLedger(db, {
    storeId,
    giftCardId: created.giftCard.id,
    type: "redeem",
    amount: -100,
    idempotencyKey: "enabled-redeem",
  });
  expect(redeemed.balanceAfter).toBe(4_900);
});

test("cycles disable and enable with per-transition ledger keys and no-op duplicates", async () => {
  const created = await createGiftCardForStore(db, storeId, {
    amount: 3_000,
    currencyCode: "usd",
  });
  const id = created.giftCard.id;

  await disableGiftCardForStore(db, storeId, id);
  await disableGiftCardForStore(db, storeId, id);
  await enableGiftCardForStore(db, storeId, id);
  await enableGiftCardForStore(db, storeId, id);
  await disableGiftCardForStore(db, storeId, id);
  await enableGiftCardForStore(db, storeId, id);
  await disableGiftCardForStore(db, storeId, id);

  const rows = await db
    .select()
    .from(giftCardTransaction)
    .where(eq(giftCardTransaction.giftCardId, id));
  const disables = rows.filter((row) => row.type === "disable");
  const enables = rows.filter((row) => row.type === "enable");
  expect(disables).toHaveLength(3);
  expect(enables).toHaveLength(2);

  const keys = [...disables, ...enables].map((row) => row.idempotencyKey);
  expect(keys.every((key) => Boolean(key))).toBe(true);
  expect(new Set(keys).size).toBe(5);

  const read = await getGiftCardForStore(db, storeId, id);
  expect(read.status).toBe("disabled");
  expect(
    read.transactions.filter((row) => row.type === "disable")
  ).toHaveLength(3);
  expect(
    read.transactions.filter((row) => row.type === "enable")
  ).toHaveLength(2);
});

test("extends an expired card expiry with ledger and audit entries and allows redeeming", async () => {
  const created = await createGiftCardForStore(db, storeId, {
    amount: 5_000,
    currencyCode: "usd",
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const expiredAt = new Date(Date.now() - 60_000);
  await db
    .update(giftCard)
    .set({ expiresAt: expiredAt })
    .where(eq(giftCard.id, created.giftCard.id));

  await expect(
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: created.giftCard.id,
      type: "redeem",
      amount: -100,
      idempotencyKey: "expired-before-extend",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const nextExpiry = new Date(Date.now() + 30 * 86_400_000);
  const extended = await extendGiftCardExpiryForStore(
    db,
    storeId,
    created.giftCard.id,
    { expiresAt: nextExpiry.toISOString() },
    { actorId: "usr_extend" }
  );
  expect(extended.expiresAt).toBe(nextExpiry.toISOString());

  // Replaying the same target is idempotent and writes no second ledger row.
  await extendGiftCardExpiryForStore(db, storeId, created.giftCard.id, {
    expiresAt: nextExpiry.toISOString(),
  });

  const read = await getGiftCardForStore(db, storeId, created.giftCard.id);
  expect(
    read.transactions.filter((row) => row.type === "extend_expiry")
  ).toHaveLength(1);
  const audits = await db.select().from(auditLog);
  expect(
    audits.some(
      (row) =>
        row.resource === "gift-cards" &&
        row.resourceId === created.giftCard.id &&
        row.metadata?.action === "extend-expiry" &&
        row.actorId === "usr_extend"
    )
  ).toBe(true);

  const redeemed = await applyGiftCardLedger(db, {
    storeId,
    giftCardId: created.giftCard.id,
    type: "redeem",
    amount: -100,
    idempotencyKey: "after-extend-redeem",
  });
  expect(redeemed.balanceAfter).toBe(4_900);
});

test("rotates encryption keys with a v2 key-id envelope and rejects an unknown key", async () => {
  const keyA = "{{SECRET_rotation_key_a}}";
  const keyB = "{{SECRET_rotation_key_b}}";
  const created = await createGiftCardForStore(
    db,
    storeId,
    { amount: 1_000, currencyCode: "usd" },
    { encryptionKey: keyA }
  );
  const [row] = await db
    .select()
    .from(giftCard)
    .where(eq(giftCard.id, created.giftCard.id));
  expect(row.codeCiphertext).toMatch(
    new RegExp(`^v2\\.${giftCardKeyId(keyA)}\\.`)
  );
  expect(
    await decryptGiftCardCode(row.codeCiphertext!, keyA)
  ).toBe(normalizeGiftCardCode(created.code!));

  // Rotating to B with A as predecessor keeps reveal available.
  const rotated = await getGiftCardForStore(
    db,
    storeId,
    created.giftCard.id,
    { encryptionKey: keyB, previousEncryptionKeys: [keyA] }
  );
  expect(rotated.revealAvailable).toBe(true);
  const revealed = await revealGiftCardCodeForStore(
    db,
    storeId,
    created.giftCard.id,
    { encryptionKey: keyB, previousEncryptionKeys: [keyA] }
  );
  expect(normalizeGiftCardCode(revealed.code)).toBe(
    normalizeGiftCardCode(created.code!)
  );
  expect(
    await canDecryptGiftCardCiphertextAsync(row.codeCiphertext, keyB, [keyA])
  ).toBe(true);

  // Without the previous key the card is not revealable and reveal fails
  // with a clear key-mismatch error.
  const missing = await getGiftCardForStore(
    db,
    storeId,
    created.giftCard.id,
    { encryptionKey: keyB }
  );
  expect(missing.revealAvailable).toBe(false);
  expect(
    await canDecryptGiftCardCiphertextAsync(row.codeCiphertext, keyB)
  ).toBe(false);
  await expect(
    revealGiftCardCodeForStore(db, storeId, created.giftCard.id, {
      encryptionKey: keyB,
    })
  ).rejects.toMatchObject({
    type: "invalid_data",
    code: "gift_card_key_mismatch",
    message: expect.stringContaining("GIFT_CARD_ENCRYPTION_KEY_PREVIOUS"),
  });

  expect(parseGiftCardPreviousKeys(" key-a, key-b ,, key-a ")).toEqual([
    "key-a",
    "key-b",
  ]);
  const extraCode = generateGiftCardCode();
  const extraPayload = await encryptGiftCardCode(extraCode, keyA);
  expect(extraPayload.startsWith(`v2.${giftCardKeyId(keyA)}.`)).toBe(true);
});

test("decrypts legacy v1 ciphertext with the current or a previous key", async () => {
  const secret = "{{SECRET_legacy_key_a}}";
  const nextSecret = "{{SECRET_legacy_key_b}}";
  const legacyCode = generateGiftCardCode();
  const legacy = await encryptLegacyV1(legacyCode, secret);
  expect(legacy.startsWith("v1.")).toBe(true);
  expect(await decryptGiftCardCode(legacy, secret)).toBe(
    normalizeGiftCardCode(legacyCode)
  );
  expect(
    await decryptGiftCardCode(legacy, nextSecret, [secret])
  ).toBe(normalizeGiftCardCode(legacyCode));
  await expect(
    decryptGiftCardCode(legacy, nextSecret)
  ).rejects.toMatchObject({
    type: "invalid_data",
    code: "gift_card_key_mismatch",
  });

  // Reads validate legacy v1 ciphertexts against the keyring instead of
  // reporting revealAvailable merely because some key is configured.
  const created = await createGiftCardForStore(
    db,
    storeId,
    { amount: 1_000, currencyCode: "usd" },
    { encryptionKey: secret }
  );
  const legacyForCard = await encryptLegacyV1(legacyCode, secret);
  await db
    .update(giftCard)
    .set({ codeCiphertext: legacyForCard })
    .where(eq(giftCard.id, created.giftCard.id));

  const wrongKey = await getGiftCardForStore(
    db,
    storeId,
    created.giftCard.id,
    { encryptionKey: nextSecret }
  );
  expect(wrongKey.revealAvailable).toBe(false);
  expect(
    await canDecryptGiftCardCiphertextAsync(legacyForCard, nextSecret)
  ).toBe(false);
  expect(
    await canDecryptGiftCardCiphertextAsync(legacyForCard, nextSecret, [
      secret,
    ])
  ).toBe(true);
  const rotatedKey = await getGiftCardForStore(
    db,
    storeId,
    created.giftCard.id,
    { encryptionKey: nextSecret, previousEncryptionKeys: [secret] }
  );
  expect(rotatedKey.revealAvailable).toBe(true);
});

test("rejects cross-store customer, order and line item references", async () => {
  await db.insert(store).values({
    id: "str_ref_other",
    name: "Reference store",
    handle: "reference-store",
  });
  await db.insert(customer).values({
    id: "cus_ref_other",
    storeId: "str_ref_other",
    email: "other@example.com",
  } as never);
  await db.insert(cart).values({
    id: "cart_ref_other",
    storeId: "str_ref_other",
    currencyCode: "usd",
  } as never);
  await db.insert(order).values({
    id: "ord_ref_other",
    storeId: "str_ref_other",
    cartId: "cart_ref_other",
    displayId: 1,
    currencyCode: "usd",
    email: "other@example.com",
  } as never);
  await db.insert(orderLineItem).values({
    id: "item_ref_other",
    storeId: "str_ref_other",
    orderId: "ord_ref_other",
    title: "Gift card",
    quantity: 1,
    unitPrice: 1000,
    requiresShipping: false,
  } as never);

  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
      customerId: "cus_ref_other",
    })
  ).rejects.toMatchObject({ type: "not_found" });

  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
      orderId: "ord_ref_other",
      lineItemId: "item_ref_other",
      sequence: 0,
    })
  ).rejects.toMatchObject({ type: "not_found" });

  await expect(
    createGiftCardForStore(db, storeId, {
      amount: 100,
      currencyCode: "usd",
      lineItemId: "item_ref_other",
      sequence: 0,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });
});

test("cross-store reads and mutations return not_found", async () => {
  await db.insert(store).values({
    id: "str_other",
    name: "Other store",
    handle: "other-store",
  });
  const other = await createGiftCardForStore(db, "str_other", {
    amount: 700,
    currencyCode: "usd",
  });

  await expect(
    getGiftCardForStore(db, storeId, other.giftCard.id)
  ).rejects.toMatchObject({ type: "not_found" });
  await expect(
    disableGiftCardForStore(db, storeId, other.giftCard.id)
  ).rejects.toMatchObject({ type: "not_found" });
  await expect(
    regenerateGiftCardCodeForStore(db, storeId, other.giftCard.id)
  ).rejects.toMatchObject({ type: "not_found" });
  await expect(
    revealGiftCardCodeForStore(db, storeId, other.giftCard.id, {
      encryptionKey: ENCRYPTION_KEY,
    })
  ).rejects.toMatchObject({ type: "not_found" });
});

test("lists cards for the store with pagination and filters", async () => {
  await db.insert(store).values({
    id: "str_other",
    name: "Other store",
    handle: "other-store",
  });
  await createGiftCardForStore(db, "str_other", {
    amount: 100,
    currencyCode: "usd",
  });

  const first = await createGiftCardForStore(db, storeId, {
    amount: 100,
    currencyCode: "usd",
  });
  await createGiftCardForStore(db, storeId, {
    amount: 200,
    currencyCode: "usd",
  });
  await createGiftCardForStore(db, storeId, {
    amount: 300,
    currencyCode: "usd",
  });
  await disableGiftCardForStore(db, storeId, first.giftCard.id);

  const page1 = await listGiftCardsForStore(
    db,
    storeId,
    parseListParams({ limit: "2", offset: "0" })
  );
  expect(page1.count).toBe(3);
  expect(page1.giftCards).toHaveLength(2);

  const page2 = await listGiftCardsForStore(
    db,
    storeId,
    parseListParams({ limit: "2", offset: "2" })
  );
  expect(page2.count).toBe(3);
  expect(page2.giftCards).toHaveLength(1);

  const activeOnly = await listGiftCardsForStore(
    db,
    storeId,
    parseListParams({ limit: "20" }),
    { status: "active" }
  );
  expect(activeOnly.count).toBe(2);
  expect(
    activeOnly.giftCards.some((card) => card.id === first.giftCard.id)
  ).toBe(false);

  const disabledOnly = await listGiftCardsForStore(
    db,
    storeId,
    parseListParams({ limit: "20" }),
    { status: "disabled" }
  );
  expect(disabledOnly.giftCards.map((card) => card.id)).toEqual([
    first.giftCard.id,
  ]);
  expect(disabledOnly.giftCards[0].codeLast4).toBe(
    first.giftCard.codeLast4
  );
});

// ---------------------------------------------------------------------------
// HTTP surface
// ---------------------------------------------------------------------------

const PASSWORD = "supersecret123";
const OWNER_EMAIL = "giftcards-owner@example.com";

async function signUpAndSignIn(email: string): Promise<string> {
  const signUp = await app.request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password: PASSWORD, name: email }),
  });
  if (signUp.status !== 200) {
    throw new Error(`sign-up failed: ${await signUp.text()}`);
  }

  await env.DB.prepare("update user set email_verified = 1 where email = ?")
    .bind(email)
    .run();

  const signIn = await app.request("http://localhost/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (signIn.status !== 200) {
    throw new Error(`sign-in failed: ${await signIn.text()}`);
  }
  const setCookie = signIn.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/better-auth\.session_token=[^;]+/);
  if (!match) {
    throw new Error("no session cookie issued");
  }
  return match[0];
}

async function adminRequest(
  path: string,
  init: RequestInit,
  cookie: string,
  runtimeEnv: unknown = env
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-store-id", storeId);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(
    `http://localhost/api${path}`,
    { ...init, headers },
    runtimeEnv as never
  );
}

describe("gift card admin HTTP API", () => {
  let cookie = "";

  beforeEach(async () => {
    cookie = await signUpAndSignIn(OWNER_EMAIL);
    await env.DB.prepare(
      "insert into store_member (id, store_id, user_id, role) values ('stmem_gc_owner', ?, (select id from user where email = ?), 'owner')"
    )
      .bind(storeId, OWNER_EMAIL)
      .run();
  });

  test("requires a session, a store header, and store membership", async () => {
    const unauthenticated = await app.request(
      "http://localhost/api/gift-cards",
      { headers: { "x-store-id": storeId } }
    );
    expect(unauthenticated.status).toBe(401);

    const noStore = await app.request("http://localhost/api/gift-cards", {
      headers: { cookie },
    });
    expect(noStore.status).toBe(400);

    const stranger = await signUpAndSignIn("giftcards-stranger@example.com");
    const notMember = await app.request("http://localhost/api/gift-cards", {
      headers: { cookie: stranger, "x-store-id": storeId },
    });
    expect(notMember.status).toBe(404);
  });

  test("issues once per idempotency key and never leaks code material", async () => {
    const body = JSON.stringify({ amount: 2500, currencyCode: "usd" });
    const first = await adminRequest(
      "/gift-cards",
      {
        method: "POST",
        headers: { "Idempotency-Key": "http-gift-card-issue" },
        body,
      },
      cookie
    );
    expect(first.status).toBe(201);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const firstBody = (await first.json()) as {
      giftCard: { id: string; codeLast4: string; revealAvailable: boolean };
      code: string | null;
    };
    expect(firstBody.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    // The test worker configures GIFT_CARD_ENCRYPTION_KEY, so the admin
    // issue route stores a ciphertext and the card is revealable.
    expect(firstBody.giftCard.revealAvailable).toBe(true);
    expect(JSON.stringify(firstBody)).not.toContain("codeHash");
    expect(JSON.stringify(firstBody)).not.toContain("codeCiphertext");

    const replay = await adminRequest(
      "/gift-cards",
      {
        method: "POST",
        headers: { "Idempotency-Key": "http-gift-card-issue" },
        body,
      },
      cookie
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get("cache-control")).toBe("no-store");
    const replayBody = (await replay.json()) as {
      giftCard: { id: string };
      code: string | null;
    };
    expect(replayBody.giftCard.id).toBe(firstBody.giftCard.id);

    const cards = await db.select().from(giftCard);
    expect(cards).toHaveLength(1);
    const ledger = await db.select().from(giftCardTransaction);
    expect(
      ledger.filter((row) => row.idempotencyKey === "http-gift-card-issue")
    ).toHaveLength(1);

    const list = await adminRequest(
      "/gift-cards?limit=10&offset=0",
      {},
      cookie
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      giftCards: Record<string, unknown>[];
      count: number;
      limit: number;
      offset: number;
    };
    expect(listBody.count).toBe(1);
    expect(listBody.giftCards).toHaveLength(1);
    expect(listBody.limit).toBe(10);
    expect(listBody.offset).toBe(0);
    expect(listBody.giftCards[0]).not.toHaveProperty("code");
    expect(JSON.stringify(listBody)).not.toContain("codeHash");
    expect(JSON.stringify(listBody)).not.toContain("codeCiphertext");

    const detail = await adminRequest(
      `/gift-cards/${firstBody.giftCard.id}`,
      {},
      cookie
    );
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      giftCard: Record<string, unknown> & {
        transactions: unknown[];
      };
    };
    expect(detailBody.giftCard.transactions).toHaveLength(1);
    expect(detailBody.giftCard).not.toHaveProperty("code");
    expect(JSON.stringify(detailBody)).not.toContain("codeHash");
    expect(JSON.stringify(detailBody)).not.toContain("codeCiphertext");

    const disabled = await adminRequest(
      `/gift-cards/${firstBody.giftCard.id}/disable`,
      { method: "POST" },
      cookie
    );
    expect(disabled.status).toBe(200);
    const disabledBody = (await disabled.json()) as {
      giftCard: { status: string };
    };
    expect(disabledBody.giftCard.status).toBe("disabled");
  });

  test("reveal fails closed without the encryption key and is no-store", async () => {
    const created = await createGiftCardForStore(db, storeId, {
      amount: 1000,
      currencyCode: "usd",
    });
    const response = await adminRequest(
      `/gift-cards/${created.giftCard.id}/reveal`,
      { method: "POST" },
      cookie
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as {
      type: string;
      code?: string;
    };
    expect(body).toMatchObject({
      type: "not_allowed",
      code: "gift_card_reveal_unavailable",
    });
  });

  test("hides cards from another store with a 404", async () => {
    await db.insert(store).values({
      id: "str_http_other",
      name: "Other store",
      handle: "other-http-store",
    });
    const other = await createGiftCardForStore(db, "str_http_other", {
      amount: 900,
      currencyCode: "usd",
    });

    const response = await adminRequest(
      `/gift-cards/${other.giftCard.id}`,
      {},
      cookie
    );
    expect(response.status).toBe(404);

    const disable = await adminRequest(
      `/gift-cards/${other.giftCard.id}/disable`,
      { method: "POST" },
      cookie
    );
    expect(disable.status).toBe(404);
  });

  test("enables and extends expiry over HTTP and validates expiry input", async () => {
    const currentExpiry = new Date(Date.now() + 10 * 86_400_000);
    const created = await createGiftCardForStore(db, storeId, {
      amount: 2_000,
      currencyCode: "usd",
      expiresAt: currentExpiry.toISOString(),
    });

    const disabled = await adminRequest(
      `/gift-cards/${created.giftCard.id}/disable`,
      { method: "POST" },
      cookie
    );
    expect(disabled.status).toBe(200);

    const enabled = await adminRequest(
      `/gift-cards/${created.giftCard.id}/enable`,
      { method: "POST" },
      cookie
    );
    expect(enabled.status).toBe(200);
    const enabledBody = (await enabled.json()) as {
      giftCard: { status: string };
    };
    expect(enabledBody.giftCard.status).toBe("active");

    const past = await adminRequest(
      `/gift-cards/${created.giftCard.id}/extend-expiry`,
      {
        method: "POST",
        body: JSON.stringify({
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      },
      cookie
    );
    expect(past.status).toBe(400);

    const earlier = await adminRequest(
      `/gift-cards/${created.giftCard.id}/extend-expiry`,
      {
        method: "POST",
        body: JSON.stringify({
          expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        }),
      },
      cookie
    );
    expect(earlier.status).toBe(400);

    const nextExpiry = new Date(Date.now() + 20 * 86_400_000);
    const extended = await adminRequest(
      `/gift-cards/${created.giftCard.id}/extend-expiry`,
      {
        method: "POST",
        body: JSON.stringify({ expiresAt: nextExpiry.toISOString() }),
      },
      cookie
    );
    expect(extended.status).toBe(200);
    const extendedBody = (await extended.json()) as {
      giftCard: { expiresAt: string; status: string };
    };
    expect(extendedBody.giftCard.expiresAt).toBe(nextExpiry.toISOString());
    expect(extendedBody.giftCard.status).toBe("active");

    const detail = await adminRequest(
      `/gift-cards/${created.giftCard.id}`,
      {},
      cookie
    );
    const detailBody = (await detail.json()) as {
      giftCard: { transactions: Array<{ type: string }> };
    };
    expect(detailBody.giftCard.transactions.map((row) => row.type)).toEqual(
      expect.arrayContaining(["disable", "enable", "extend_expiry"])
    );
  });

  test("validates the admin issuance amount bound and future expiry over HTTP", async () => {
    const tooLarge = await adminRequest(
      "/gift-cards",
      {
        method: "POST",
        body: JSON.stringify({
          amount: MAX_GIFT_CARD_AMOUNT + 1,
          currencyCode: "usd",
        }),
      },
      cookie
    );
    expect(tooLarge.status).toBe(400);

    const pastExpiry = await adminRequest(
      "/gift-cards",
      {
        method: "POST",
        body: JSON.stringify({
          amount: 1_000,
          currencyCode: "usd",
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      },
      cookie
    );
    expect(pastExpiry.status).toBe(400);
    expect(await db.select().from(giftCard)).toHaveLength(0);
  });

  test("reveals with a rotated key when the previous key is configured in the env", async () => {
    const keyA = "{{SECRET_http_rotation_a}}";
    const keyB = "{{SECRET_http_rotation_b}}";
    const created = await createGiftCardForStore(
      db,
      storeId,
      { amount: 1_500, currencyCode: "usd" },
      { encryptionKey: keyA }
    );
    const rotatedEnv = {
      ...env,
      GIFT_CARD_ENCRYPTION_KEY: keyB,
      GIFT_CARD_ENCRYPTION_KEY_PREVIOUS: ` ${keyA} , obsolete-ignored `,
    };

    const detail = await adminRequest(
      `/gift-cards/${created.giftCard.id}`,
      {},
      cookie,
      rotatedEnv
    );
    expect(detail.status).toBe(200);
    expect(
      ((await detail.json()) as { giftCard: { revealAvailable: boolean } })
        .giftCard.revealAvailable
    ).toBe(true);

    const revealed = await adminRequest(
      `/gift-cards/${created.giftCard.id}/reveal`,
      { method: "POST" },
      cookie,
      rotatedEnv
    );
    expect(revealed.status).toBe(200);
    const revealedBody = (await revealed.json()) as { code: string };
    expect(normalizeGiftCardCode(revealedBody.code)).toBe(
      normalizeGiftCardCode(created.code!)
    );

    const withoutPrevious = {
      ...env,
      GIFT_CARD_ENCRYPTION_KEY: keyB,
      GIFT_CARD_ENCRYPTION_KEY_PREVIOUS: undefined,
    };
    const hidden = await adminRequest(
      `/gift-cards/${created.giftCard.id}`,
      {},
      cookie,
      withoutPrevious
    );
    expect(
      ((await hidden.json()) as { giftCard: { revealAvailable: boolean } })
        .giftCard.revealAvailable
    ).toBe(false);

    const failed = await adminRequest(
      `/gift-cards/${created.giftCard.id}/reveal`,
      { method: "POST" },
      cookie,
      withoutPrevious
    );
    expect(failed.status).toBe(400);
    expect(await failed.json()).toMatchObject({
      type: "invalid_data",
      code: "gift_card_key_mismatch",
    });
  });
});
