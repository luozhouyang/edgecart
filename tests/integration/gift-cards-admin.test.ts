import { beforeEach, expect, test } from "vitest";
import {
  auditLog,
  createGiftCardForStore,
  disableGiftCardForStore,
  findGiftCardByCode,
  getGiftCardForStore,
  giftCard,
  giftCardTransaction,
  listGiftCardsForStore,
  normalizeGiftCardCode,
  parseListParams,
  regenerateGiftCardCodeForStore,
  revealGiftCardCodeForStore,
  store,
} from "../../packages/commerce/src/index.ts";
import type { CommerceDatabase } from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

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
});

test("replays an issuance idempotency key without issuing twice", async () => {
  const input = {
    amount: 1000,
    currencyCode: "usd",
    idempotencyKey: "issue-once",
  };
  const first = await createGiftCardForStore(db, storeId, input, {
    encryptionKey: "test-secret",
  });
  const replay = await createGiftCardForStore(db, storeId, input, {
    encryptionKey: "test-secret",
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
        row.resource === "gift_card" &&
        row.resourceId === created.giftCard.id &&
        row.metadata?.action === "regenerate_code"
    )
  ).toBe(true);
});

test("reveals the code only when encryption is configured, and audits it", async () => {
  const encrypted = await createGiftCardForStore(
    db,
    storeId,
    { amount: 1000, currencyCode: "usd" },
    { encryptionKey: "test-secret" }
  );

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
    { encryptionKey: "test-secret", actorId: "usr_test" }
  );
  expect(normalizeGiftCardCode(revealed.code)).toBe(
    normalizeGiftCardCode(encrypted.code!)
  );
  expect(revealed.giftCard.codeLast4).toBe(encrypted.giftCard.codeLast4);

  const audits = await db.select().from(auditLog);
  expect(
    audits.some(
      (row) =>
        row.resource === "gift_card" &&
        row.resourceId === encrypted.giftCard.id &&
        row.metadata?.action === "reveal_code" &&
        row.actorId === "usr_test"
    )
  ).toBe(true);

  // A hash-only card cannot be revealed even when a key is configured.
  const hashOnly = await createGiftCardForStore(db, storeId, {
    amount: 500,
    currencyCode: "usd",
  });
  await expect(
    revealGiftCardCodeForStore(db, storeId, hashOnly.giftCard.id, {
      encryptionKey: "test-secret",
    })
  ).rejects.toMatchObject({
    type: "not_allowed",
    code: "gift_card_reveal_unavailable",
  });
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
      encryptionKey: "test-secret",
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
