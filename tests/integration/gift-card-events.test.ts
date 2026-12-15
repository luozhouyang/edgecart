import { beforeEach, describe, expect, test } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import {
  addLineItemToCart,
  applyGiftCardToCart,
  createCartForStore,
  createGiftCardForStore,
  disableGiftCardForStore,
  outboxEvent,
  regenerateGiftCardCodeForStore,
  removeGiftCardFromCart,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: CommerceDatabase;
let storeId = "";
let variantId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  variantId = seeded.variantId;
});

async function events(eventType: string) {
  return await db
    .select()
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.storeId, storeId),
        eq(outboxEvent.eventType, eventType)
      )
    )
    .orderBy(asc(outboxEvent.createdAt), asc(outboxEvent.id));
}

describe("gift card domain events", () => {
  test("emits issued, disabled and code_regenerated events in the write batch", async () => {
    const created = await createGiftCardForStore(db, storeId, {
      amount: 2_500,
      currencyCode: "usd",
    });
    const cardId = created.giftCard.id;

    const issued = await events("gift_card.issued");
    expect(issued).toHaveLength(1);
    expect(issued[0]).toMatchObject({
      aggregateType: "gift_card",
      aggregateId: cardId,
      payload: {
        gift_card_id: cardId,
        amount: 2_500,
        currency_code: "usd",
        code_last4: created.giftCard.codeLast4,
      },
    });

    await disableGiftCardForStore(db, storeId, cardId);
    const disabled = await events("gift_card.disabled");
    expect(disabled).toHaveLength(1);
    expect(disabled[0]).toMatchObject({
      aggregateId: cardId,
      payload: { gift_card_id: cardId, status: "disabled" },
    });

    // Repeating the transition is a no-op and must not append another event.
    await disableGiftCardForStore(db, storeId, cardId);
    expect(await events("gift_card.disabled")).toHaveLength(1);

    const regenerated = await regenerateGiftCardCodeForStore(
      db,
      storeId,
      cardId
    );
    const regeneratedEvents = await events("gift_card.code_regenerated");
    expect(regeneratedEvents).toHaveLength(1);
    expect(regeneratedEvents[0]?.payload).toMatchObject({
      gift_card_id: cardId,
      code_last4: regenerated.giftCard.codeLast4,
    });
    expect(JSON.stringify(regeneratedEvents[0]?.payload)).not.toContain(
      regenerated.code
    );
  });

  test("emits redeemed and refunded events for cart apply/remove", async () => {
    const card = await createGiftCardForStore(db, storeId, {
      amount: 2_000,
      currencyCode: "usd",
    });
    const cart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, cart.id, {
      variantId,
      quantity: 1,
    } as never);

    await applyGiftCardToCart(db, storeId, cart.id, {
      code: card.code!,
      amount: 1_500,
    });
    const redeemed = await events("gift_card.redeemed");
    expect(redeemed).toHaveLength(1);
    expect(redeemed[0]).toMatchObject({
      aggregateId: card.giftCard.id,
      payload: {
        gift_card_id: card.giftCard.id,
        cart_id: cart.id,
        amount: 1_500,
        code_last4: card.giftCard.codeLast4,
      },
    });

    await removeGiftCardFromCart(db, storeId, cart.id, card.giftCard.id);
    const refunded = await events("gift_card.refunded");
    expect(refunded).toHaveLength(1);
    expect(refunded[0]?.payload).toMatchObject({
      gift_card_id: card.giftCard.id,
      cart_id: cart.id,
      amount: 1_500,
      reason: "cart_removal",
    });
  });
});
