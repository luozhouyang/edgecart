import { beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  auditLog,
  createGiftCardForStore,
  disableGiftCardForStore,
  enableGiftCardForStore,
  extendGiftCardExpiryForStore,
  giftCard,
  giftCardTransaction,
  regenerateGiftCardCodeForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { applyGiftCardLedger } from "./gift-card-ledger-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const DAY_MS = 86_400_000;

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
});

async function createCard(amount = 5_000, expiresInDays?: number) {
  return await createGiftCardForStore(db, storeId, {
    amount,
    currencyCode: "usd",
    ...(expiresInDays !== undefined
      ? { expiresAt: new Date(Date.now() + expiresInDays * DAY_MS).toISOString() }
      : {}),
  });
}

async function readCard(id: string) {
  const [row] = await db
    .select()
    .from(giftCard)
    .where(eq(giftCard.id, id));
  return row;
}

async function ledgerRows(id: string) {
  return await db
    .select()
    .from(giftCardTransaction)
    .where(eq(giftCardTransaction.giftCardId, id));
}

async function auditRows(id: string) {
  return await db
    .select()
    .from(auditLog)
    .where(eq(auditLog.resourceId, id));
}

/**
 * Pauses the next D1 batch after the caller has finished its pre-read, so a
 * concurrent write can invalidate the compare-and-set deterministically.
 */
function pauseBatch(database: CommerceDatabase) {
  let markArrived!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    markArrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "batch") {
        return async (statements: any[]) => {
          markArrived();
          await gate;
          return await target.batch(statements as never);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { proxy, arrived, release };
}

/**
 * Lets the paused D1 batch commit and then throws before the service can run
 * any post-batch code, simulating process death right after batch commit.
 */
function pauseBatchAndCrashAfterCommit(database: CommerceDatabase) {
  let markArrived!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    markArrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "batch") {
        return async (statements: any[]) => {
          markArrived();
          await gate;
          await target.batch(statements as never);
          throw new Error("simulated crash after batch commit");
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { proxy, arrived, release };
}

function settle<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ status: "fulfilled" as const, value }),
    (reason) => ({ status: "rejected" as const, reason })
  );
}

describe("gift card state transitions", () => {
  test("repeated disable, enable and extend calls are idempotent no-ops", async () => {
    const created = await createCard(3_000, 10);
    const id = created.giftCard.id;
    const nextExpiry = new Date(Date.now() + 20 * DAY_MS).toISOString();

    await disableGiftCardForStore(db, storeId, id);
    await disableGiftCardForStore(db, storeId, id);
    await enableGiftCardForStore(db, storeId, id, { actorId: "usr_repeat" });
    await enableGiftCardForStore(db, storeId, id, { actorId: "usr_repeat" });
    await extendGiftCardExpiryForStore(
      db,
      storeId,
      id,
      { expiresAt: nextExpiry },
      { actorId: "usr_repeat" }
    );
    await extendGiftCardExpiryForStore(
      db,
      storeId,
      id,
      { expiresAt: nextExpiry },
      { actorId: "usr_repeat" }
    );

    const rows = await ledgerRows(id);
    expect(rows.filter((row) => row.type === "disable")).toHaveLength(1);
    expect(rows.filter((row) => row.type === "enable")).toHaveLength(1);
    expect(rows.filter((row) => row.type === "extend_expiry")).toHaveLength(1);

    const audits = await auditRows(id);
    expect(
      audits.filter((row) => row.metadata?.action === "enable")
    ).toHaveLength(1);
    expect(
      audits.filter((row) => row.metadata?.action === "extend-expiry")
    ).toHaveLength(1);

    const card = await readCard(id);
    expect(card.status).toBe("active");
    expect(card.expiresAt?.toISOString()).toBe(nextExpiry);
  });

  test("concurrent disable calls write one transition row and both replay idempotently", async () => {
    const created = await createCard(2_000);
    const id = created.giftCard.id;
    const first = pauseBatch(db);
    const second = pauseBatch(db);

    const firstOutcome = settle(disableGiftCardForStore(first.proxy, storeId, id));
    const secondOutcome = settle(disableGiftCardForStore(second.proxy, storeId, id));
    await Promise.all([first.arrived, second.arrived]);
    first.release();
    second.release();

    const outcomes = await Promise.all([firstOutcome, secondOutcome]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") {
        expect(outcome.value.status).toBe("disabled");
        expect(outcome.value.balance).toBe(2_000);
      }
    }

    const disables = (await ledgerRows(id)).filter(
      (row) => row.type === "disable"
    );
    expect(disables).toHaveLength(1);
    expect(disables[0].balanceAfter).toBe(2_000);
    expect(await auditRows(id)).toHaveLength(0);
    expect((await readCard(id)).status).toBe("disabled");
  });

  test("concurrent enable calls write one ledger and one audit row and both replay idempotently", async () => {
    const created = await createCard(2_000);
    const id = created.giftCard.id;
    await disableGiftCardForStore(db, storeId, id);

    const first = pauseBatch(db);
    const second = pauseBatch(db);
    const firstOutcome = settle(
      enableGiftCardForStore(first.proxy, storeId, id, { actorId: "usr_one" })
    );
    const secondOutcome = settle(
      enableGiftCardForStore(second.proxy, storeId, id, { actorId: "usr_two" })
    );
    await Promise.all([first.arrived, second.arrived]);
    first.release();
    second.release();

    const outcomes = await Promise.all([firstOutcome, secondOutcome]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") {
        expect(outcome.value.status).toBe("active");
      }
    }

    const enables = (await ledgerRows(id)).filter(
      (row) => row.type === "enable"
    );
    expect(enables).toHaveLength(1);
    const audits = (await auditRows(id)).filter(
      (row) => row.metadata?.action === "enable"
    );
    expect(audits).toHaveLength(1);
    expect(["usr_one", "usr_two"]).toContain(audits[0].actorId);
    expect((await readCard(id)).status).toBe("active");
  });

  test("disable CAS miss caused by a balance movement retries with fresh balance and one row", async () => {
    const created = await createCard(5_000);
    const id = created.giftCard.id;
    const before = await readCard(id);
    const staleKey = `internal:gift-card-disable:${storeId}:${id}:${before.updatedAt.getTime()}`;

    const paused = pauseBatch(db);
    const outcomePromise = settle(
      disableGiftCardForStore(paused.proxy, storeId, id)
    );
    await paused.arrived;

    const moved = await applyGiftCardLedger(db, {
      storeId,
      giftCardId: id,
      type: "redeem",
      amount: -100,
      idempotencyKey: "disable-cas-miss-redeem",
    });
    expect(moved.balanceAfter).toBe(4_900);
    paused.release();

    const outcome = await outcomePromise;
    expect(outcome.status).toBe("fulfilled");
    if (outcome.status === "fulfilled") {
      expect(outcome.value.status).toBe("disabled");
      expect(outcome.value.balance).toBe(4_900);
    }

    const disables = (await ledgerRows(id)).filter(
      (row) => row.type === "disable"
    );
    expect(disables).toHaveLength(1);
    expect(disables[0].balanceAfter).toBe(4_900);
    expect(disables[0].idempotencyKey).not.toBe(staleKey);
    expect(await auditRows(id)).toHaveLength(0);
  });

  test("extend CAS miss inserts no ledger or audit rows and conflicts", async () => {
    const created = await createCard(5_000, 10);
    const id = created.giftCard.id;
    const before = await readCard(id);
    const targetExpiry = new Date(Date.now() + 20 * DAY_MS);

    const paused = pauseBatch(db);
    const outcomePromise = settle(
      extendGiftCardExpiryForStore(
        paused.proxy,
        storeId,
        id,
        { expiresAt: targetExpiry.toISOString() },
        { actorId: "usr_lost_extend" }
      )
    );
    await paused.arrived;

    await applyGiftCardLedger(db, {
      storeId,
      giftCardId: id,
      type: "redeem",
      amount: -100,
      idempotencyKey: "extend-cas-miss-redeem",
    });
    paused.release();

    const outcome = await outcomePromise;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toMatchObject({
        type: "conflict",
        code: "gift_card_conflict",
      });
    }

    const rows = await ledgerRows(id);
    expect(rows.filter((row) => row.type === "extend_expiry")).toHaveLength(0);
    const audits = await auditRows(id);
    expect(
      audits.filter((row) => row.metadata?.action === "extend-expiry")
    ).toHaveLength(0);

    const card = await readCard(id);
    expect(card.expiresAt?.getTime()).toBe(before.expiresAt?.getTime());
    expect(card.balance).toBe(4_900);

    // A fresh retry after the conflict writes exactly one transition.
    await extendGiftCardExpiryForStore(
      db,
      storeId,
      id,
      { expiresAt: targetExpiry.toISOString() },
      { actorId: "usr_fresh_extend" }
    );
    const extended = (await ledgerRows(id)).filter(
      (row) => row.type === "extend_expiry"
    );
    expect(extended).toHaveLength(1);
    expect(extended[0].balanceAfter).toBe(4_900);
    expect(extended[0].idempotencyKey).toContain(
      `gift-card-extend-expiry:${storeId}:${id}:${targetExpiry.getTime()}`
    );
    expect(
      (await auditRows(id)).filter(
        (row) => row.metadata?.action === "extend-expiry"
      )
    ).toHaveLength(1);
  });

  test("concurrent extends to the same target are idempotent", async () => {
    const created = await createCard(5_000, 10);
    const id = created.giftCard.id;
    const targetExpiry = new Date(Date.now() + 20 * DAY_MS).toISOString();

    const paused = pauseBatch(db);
    const loserPromise = settle(
      extendGiftCardExpiryForStore(
        paused.proxy,
        storeId,
        id,
        { expiresAt: targetExpiry },
        { actorId: "usr_loser" }
      )
    );
    await paused.arrived;

    const winner = await extendGiftCardExpiryForStore(
      db,
      storeId,
      id,
      { expiresAt: targetExpiry },
      { actorId: "usr_winner" }
    );
    paused.release();

    const loser = await loserPromise;
    expect(loser.status).toBe("fulfilled");
    if (loser.status === "fulfilled") {
      expect(loser.value.expiresAt).toBe(targetExpiry);
    }
    expect(winner.expiresAt).toBe(targetExpiry);

    const extendsRows = (await ledgerRows(id)).filter(
      (row) => row.type === "extend_expiry"
    );
    expect(extendsRows).toHaveLength(1);
    const audits = (await auditRows(id)).filter(
      (row) => row.metadata?.action === "extend-expiry"
    );
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe("usr_winner");
  });

  test("disable CAS miss on a deleted card inserts no ledger row", async () => {
    const created = await createCard(1_500);
    const id = created.giftCard.id;

    const paused = pauseBatch(db);
    const outcomePromise = settle(
      disableGiftCardForStore(paused.proxy, storeId, id)
    );
    await paused.arrived;

    await db
      .update(giftCard)
      .set({ deletedAt: new Date() })
      .where(eq(giftCard.id, id));
    paused.release();

    const outcome = await outcomePromise;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toMatchObject({ type: "not_found" });
    }
    const rows = await ledgerRows(id);
    expect(rows.filter((row) => row.type === "disable")).toHaveLength(0);
    expect(await auditRows(id)).toHaveLength(0);
  });

  test("crash after a CAS-miss disable batch leaves no bogus ledger row", async () => {
    const created = await createCard(5_000, 10);
    const id = created.giftCard.id;
    const before = await readCard(id);
    const staleKey = `internal:gift-card-disable:${storeId}:${id}:${before.updatedAt.getTime()}`;
    const nextExpiry = new Date(Date.now() + 20 * DAY_MS);

    const crashed = pauseBatchAndCrashAfterCommit(db);
    const outcomePromise = settle(
      disableGiftCardForStore(crashed.proxy, storeId, id)
    );
    await crashed.arrived;

    // Concurrent transition changes updatedAt without changing balance, so the
    // stale disable guard misses while the old unguarded insert would pass the
    // balance trigger and survive a crash before compensation.
    await extendGiftCardExpiryForStore(
      db,
      storeId,
      id,
      { expiresAt: nextExpiry.toISOString() },
      { actorId: "usr_extend_race" }
    );
    crashed.release();

    const outcome = await outcomePromise;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toMatchObject({
        message: "simulated crash after batch commit",
      });
    }

    const rows = await ledgerRows(id);
    expect(rows.filter((row) => row.type === "disable")).toHaveLength(0);
    expect(rows.some((row) => row.idempotencyKey === staleKey)).toBe(false);
    expect(rows.filter((row) => row.type === "extend_expiry")).toHaveLength(1);
    expect(await auditRows(id)).toHaveLength(1);
    const card = await readCard(id);
    expect(card.status).toBe("active");
    expect(card.expiresAt?.toISOString()).toBe(nextExpiry.toISOString());

    // Recovery: a retry after the crash commits one clean disable transition.
    const retried = await disableGiftCardForStore(db, storeId, id);
    expect(retried.status).toBe("disabled");
    expect(
      (await ledgerRows(id)).filter((row) => row.type === "disable")
    ).toHaveLength(1);
  });

  test("crash after a CAS-miss enable batch leaves no bogus ledger or audit row", async () => {
    const created = await createCard(5_000, 10);
    const id = created.giftCard.id;
    await disableGiftCardForStore(db, storeId, id);
    const disabled = await readCard(id);
    const staleKey = `internal:gift-card-enable:${storeId}:${id}:${disabled.updatedAt.getTime()}`;
    const nextExpiry = new Date(Date.now() + 20 * DAY_MS);

    const crashed = pauseBatchAndCrashAfterCommit(db);
    const outcomePromise = settle(
      enableGiftCardForStore(crashed.proxy, storeId, id, {
        actorId: "usr_crashed_enable",
      })
    );
    await crashed.arrived;

    await extendGiftCardExpiryForStore(
      db,
      storeId,
      id,
      { expiresAt: nextExpiry.toISOString() },
      { actorId: "usr_extend_race" }
    );
    crashed.release();

    const outcome = await outcomePromise;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toMatchObject({
        message: "simulated crash after batch commit",
      });
    }

    const rows = await ledgerRows(id);
    expect(rows.filter((row) => row.type === "enable")).toHaveLength(0);
    expect(rows.some((row) => row.idempotencyKey === staleKey)).toBe(false);
    expect(
      (await auditRows(id)).filter((row) => row.metadata?.action === "enable")
    ).toHaveLength(0);
    expect((await readCard(id)).status).toBe("disabled");

    const retried = await enableGiftCardForStore(db, storeId, id, {
      actorId: "usr_recovered_enable",
    });
    expect(retried.status).toBe("active");
    expect(
      (await ledgerRows(id)).filter((row) => row.type === "enable")
    ).toHaveLength(1);
    const audits = (await auditRows(id)).filter(
      (row) => row.metadata?.action === "enable"
    );
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe("usr_recovered_enable");
  });

  test("crash after a CAS-miss extend batch leaves no bogus ledger or audit row", async () => {
    const created = await createCard(5_000, 10);
    const id = created.giftCard.id;
    const before = await readCard(id);
    const staleExpiry = new Date(Date.now() + 20 * DAY_MS);
    const winnerExpiry = new Date(Date.now() + 30 * DAY_MS);

    const crashed = pauseBatchAndCrashAfterCommit(db);
    const outcomePromise = settle(
      extendGiftCardExpiryForStore(
        crashed.proxy,
        storeId,
        id,
        { expiresAt: staleExpiry.toISOString() },
        { actorId: "usr_crashed_extend" }
      )
    );
    await crashed.arrived;

    await extendGiftCardExpiryForStore(
      db,
      storeId,
      id,
      { expiresAt: winnerExpiry.toISOString() },
      { actorId: "usr_winner_extend" }
    );
    crashed.release();

    const outcome = await outcomePromise;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toMatchObject({
        message: "simulated crash after batch commit",
      });
    }

    const rows = await ledgerRows(id).then((all) =>
      all.filter((row) => row.type === "extend_expiry")
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].idempotencyKey).toContain(
      `${winnerExpiry.getTime()}`
    );
    const audits = (await auditRows(id)).filter(
      (row) => row.metadata?.action === "extend-expiry"
    );
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe("usr_winner_extend");
    const card = await readCard(id);
    expect(card.expiresAt?.getTime()).toBe(winnerExpiry.getTime());
    expect(card.expiresAt?.getTime()).not.toBe(before.expiresAt?.getTime());
  });

  test("regenerate-code CAS miss inserts no orphaned audit row", async () => {
    const created = await createCard(1_000);
    const id = created.giftCard.id;

    const paused = pauseBatch(db);
    const outcomePromise = settle(
      regenerateGiftCardCodeForStore(paused.proxy, storeId, id, {
        actorId: "usr_lost_regenerate",
      })
    );
    await paused.arrived;

    // Concurrent mutation changes updatedAt so the code-rotation guard misses.
    await db
      .update(giftCard)
      .set({ updatedAt: new Date(Date.now() + 10) })
      .where(eq(giftCard.id, id));
    paused.release();

    const outcome = await outcomePromise;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toMatchObject({
        type: "conflict",
        code: "gift_card_conflict",
      });
    }

    expect(
      (await auditRows(id)).filter(
        (row) => row.metadata?.action === "regenerate-code"
      )
    ).toHaveLength(0);
    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.storeId, storeId), eq(auditLog.resourceId, id)));
    expect(rows).toHaveLength(0);
  });
});
