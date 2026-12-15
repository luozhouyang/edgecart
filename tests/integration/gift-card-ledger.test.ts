import { beforeEach, expect, test } from "vitest";
import {
  errorMatchesConstraint,
  findGiftCardByCode,
  generateGiftCardCode,
  getGiftCardBalance,
  giftCard,
  giftCardTransaction,
  hashGiftCardCode,
  ID_PREFIX,
  newId,
  normalizeGiftCardCode,
} from "../../packages/commerce/src/index.ts";
import type { CommerceDatabase } from "../../packages/commerce/src/index.ts";
import { applyGiftCardLedger } from "./gift-card-ledger-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: CommerceDatabase;
let storeId = "";
let cardId = "";
let code = "";

async function createCard(
  options: {
    amount?: number;
    balance?: number;
    status?: "active" | "disabled";
    expiresAt?: Date | null;
    currencyCode?: string;
  } = {}
): Promise<{ id: string; code: string }> {
  const generated = generateGiftCardCode();
  const id = newId(ID_PREFIX.giftCard);
  const amount = options.amount ?? 5000;

  await db.insert(giftCard).values({
    id,
    storeId,
    codeHash: await hashGiftCardCode(generated, storeId),
    codeLast4: normalizeGiftCardCode(generated).slice(-4),
    currencyCode: options.currencyCode ?? "usd",
    initialAmount: amount,
    balance: options.balance ?? 0,
    status: options.status ?? "active",
    expiresAt: options.expiresAt ?? null,
  } as never);

  return { id, code: generated };
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;

  const card = await createCard();
  cardId = card.id;
  code = card.code;
  await applyGiftCardLedger(db, {
    storeId,
    giftCardId: cardId,
    type: "issue",
    amount: 5000,
    idempotencyKey: "issue",
    currencyCode: "usd",
  });
});

test("generates and normalizes codes", () => {
  const generated = generateGiftCardCode();
  expect(generated).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
  expect(normalizeGiftCardCode(" abcd-efgh ")).toBe("ABCDEFGH");
  expect(normalizeGiftCardCode(generated.replaceAll("-", " ").toLowerCase())).toBe(
    normalizeGiftCardCode(generated)
  );
});

test("hashes codes per store without storing plaintext", async () => {
  const card = await findGiftCardByCode(db, storeId, code.toLowerCase());
  expect(card.id).toBe(cardId);
  expect(card.codeHash).not.toBe(code);
  expect(card.codeHash).toBe(await hashGiftCardCode(code, storeId));
  expect(await hashGiftCardCode(code, "str_other")).not.toBe(card.codeHash);
  expect(card.codeLast4).toBe(normalizeGiftCardCode(code).slice(-4));
});

test("debits and credits through the ledger", async () => {
  const debit = await applyGiftCardLedger(db, {
    storeId,
    giftCardId: cardId,
    type: "redeem",
    amount: -2000,
    idempotencyKey: "r1",
    currencyCode: "usd",
  });
  expect(debit.balanceAfter).toBe(3000);
  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(3000);

  const credit = await applyGiftCardLedger(db, {
    storeId,
    giftCardId: cardId,
    type: "refund",
    amount: 500,
    idempotencyKey: "r2",
    currencyCode: "usd",
  });
  expect(credit.balanceAfter).toBe(3500);
  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(3500);

  const ledger = await db.select().from(giftCardTransaction);
  expect(
    ledger
      .map((row) => [row.type, row.amount, row.balanceAfter])
      .sort((a, b) => Number(a[2]) - Number(b[2]))
  ).toEqual([
    ["redeem", -2000, 3000],
    ["refund", 500, 3500],
    ["issue", 5000, 5000],
  ]);
});

test("rejects overdraft without moving the balance", async () => {
  await expect(
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: cardId,
      type: "redeem",
      amount: -9000,
      idempotencyKey: "over",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(5000);
  const movements = await db.select().from(giftCardTransaction);
  expect(movements.some((row) => row.idempotencyKey === "over")).toBe(false);
});

test("replays an idempotency key instead of moving funds twice", async () => {
  const first = await applyGiftCardLedger(db, {
    storeId,
    giftCardId: cardId,
    type: "redeem",
    amount: -1000,
    idempotencyKey: "same",
  });
  const replay = await applyGiftCardLedger(db, {
    storeId,
    giftCardId: cardId,
    type: "redeem",
    amount: -1000,
    idempotencyKey: "same",
  });

  expect(replay.id).toBe(first.id);
  expect(replay.replayed).toBe(true);
  expect(first.replayed).toBe(false);
  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(4000);

  const rows = await db.select().from(giftCardTransaction);
  expect(rows.filter((row) => row.idempotencyKey === "same")).toHaveLength(1);

  await expect(
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: cardId,
      type: "redeem",
      amount: -500,
      idempotencyKey: "same",
    })
  ).rejects.toMatchObject({ type: "conflict" });
});

test("concurrent debits without a key move funds exactly once", async () => {
  const attempts = await Promise.allSettled([
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: cardId,
      type: "redeem",
      amount: -4000,
    }),
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: cardId,
      type: "redeem",
      amount: -4000,
    }),
  ]);

  const successes = attempts.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  const failures = attempts.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : []
  );

  expect(successes).toHaveLength(1);
  expect(failures).toHaveLength(1);
  expect(failures[0]).toMatchObject({ type: "conflict" });

  const { balance } = await getGiftCardBalance(db, storeId, cardId);
  expect(balance).toBe(1000);
  expect(balance).toBeGreaterThanOrEqual(0);

  const debits = (await db.select().from(giftCardTransaction)).filter(
    (row) => row.type === "redeem"
  );
  expect(debits).toHaveLength(1);
  expect(debits[0]?.balanceAfter).toBe(1000);
});

test("concurrent debits with different keys move funds exactly once", async () => {
  const attempts = await Promise.allSettled([
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: cardId,
      type: "redeem",
      amount: -4000,
      idempotencyKey: "concurrent-a",
    }),
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: cardId,
      type: "redeem",
      amount: -4000,
      idempotencyKey: "concurrent-b",
    }),
  ]);

  const successes = attempts.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  const failures = attempts.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : []
  );

  expect(successes).toHaveLength(1);
  expect(failures).toHaveLength(1);
  expect(failures[0]).toMatchObject({ type: "conflict" });
  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(1000);
  expect(
    (await db.select().from(giftCardTransaction)).filter(
      (row) => row.type === "redeem"
    )
  ).toHaveLength(1);
});

test("concurrent debits with the same key replay one transaction", async () => {
  const input = {
    storeId,
    giftCardId: cardId,
    type: "redeem" as const,
    amount: -1000,
    idempotencyKey: "concurrent-same",
  };
  const results = await Promise.all([
    applyGiftCardLedger(db, input),
    applyGiftCardLedger(db, input),
  ]);

  expect(results[0]?.id).toBe(results[1]?.id);
  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(4000);
  expect(
    (await db.select().from(giftCardTransaction)).filter(
      (row) => row.idempotencyKey === "concurrent-same"
    )
  ).toHaveLength(1);
});

test("rejects expired cards", async () => {
  const expired = await createCard({
    balance: 1000,
    expiresAt: new Date(Date.now() - 60_000),
  });

  await expect(
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: expired.id,
      type: "redeem",
      amount: -100,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await expect(
    findGiftCardByCode(db, storeId, expired.code)
  ).rejects.toMatchObject({ type: "invalid_data" });

  expect((await getGiftCardBalance(db, storeId, expired.id)).balance).toBe(
    1000
  );
});

test("rejects disabled cards", async () => {
  const disabled = await createCard({ balance: 1000, status: "disabled" });

  await expect(
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: disabled.id,
      type: "redeem",
      amount: -100,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await expect(
    findGiftCardByCode(db, storeId, disabled.code)
  ).rejects.toMatchObject({ type: "invalid_data" });

  expect((await getGiftCardBalance(db, storeId, disabled.id)).balance).toBe(
    1000
  );
});

test("rejects a currency mismatch", async () => {
  await expect(
    applyGiftCardLedger(db, {
      storeId,
      giftCardId: cardId,
      type: "redeem",
      amount: -100,
      currencyCode: "eur",
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(5000);
});

test("rejects an unknown code and a missing card", async () => {
  await expect(
    findGiftCardByCode(db, storeId, "ZZZZ-ZZZZ-ZZZZ-ZZZZ")
  ).rejects.toMatchObject({ type: "not_found" });
  await expect(
    getGiftCardBalance(db, storeId, "gc_missing")
  ).rejects.toMatchObject({ type: "not_found" });
});

test("the ledger trigger rejects a mismatched balance_after", async () => {
  let caught: unknown;
  try {
    await db.insert(giftCardTransaction).values({
      id: newId(ID_PREFIX.giftCardTransaction),
      storeId,
      giftCardId: cardId,
      type: "adjust",
      amount: 100,
      balanceAfter: 9999,
    });
  } catch (error) {
    caught = error;
  }

  expect(errorMatchesConstraint(caught, "gift_card_balance_mismatch")).toBe(true);
  expect((await getGiftCardBalance(db, storeId, cardId)).balance).toBe(5000);
});
