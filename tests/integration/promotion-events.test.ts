import { beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  createCampaignForStore,
  createPromotionForStore,
  deleteCampaignForStore,
  deletePromotionForStore,
  outboxEvent,
  store,
  updateCampaignForStore,
  updatePromotionForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createPromotionSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  db = testDb();
  storeId = "str_promo_events";
  await db.insert(store).values({
    id: storeId,
    name: "Promotion events",
    handle: "promotion-events",
  });
});

async function eventTypes(): Promise<string[]> {
  const rows = await db
    .select({ eventType: outboxEvent.eventType, aggregateId: outboxEvent.aggregateId })
    .from(outboxEvent)
    .where(eq(outboxEvent.storeId, storeId));
  return rows.map((row) => row.eventType);
}

describe("promotion and campaign outbox events", () => {
  test("records create, update and delete transitions", async () => {
    const campaign = await createCampaignForStore(db, storeId, {
      name: "Autumn",
    });
    const promotion = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "SAVE10",
        status: "active",
        campaignId: campaign.id,
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    await updatePromotionForStore(db, storeId, promotion.id, {
      status: "inactive",
    });
    await deletePromotionForStore(db, storeId, promotion.id);
    await deleteCampaignForStore(db, storeId, campaign.id);

    expect(await eventTypes()).toEqual([
      "campaign.created",
      "promotion.created",
      "promotion.updated",
      "promotion.deleted",
      "campaign.deleted",
    ]);

    const [updated] = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "promotion.updated")
        )
      );
    expect(updated.aggregateId).toBe(promotion.id);
    expect(updated.payload).toMatchObject({
      id: promotion.id,
      code: "SAVE10",
      status: "inactive",
      is_automatic: false,
      campaign_id: campaign.id,
    });
  });

  test("records campaign updates", async () => {
    const campaign = await createCampaignForStore(db, storeId, {
      name: "Spring",
    });
    const updated = await updateCampaignForStore(db, storeId, campaign.id, {
      name: "Spring sale",
      updatedAt: campaign.updatedAt,
    });
    expect(updated.name).toBe("Spring sale");
    const rows = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "campaign.updated")
        )
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.aggregateId).toBe(campaign.id);
    expect(rows[0]?.payload).toMatchObject({
      id: campaign.id,
      name: "Spring sale",
    });
  });

  test("rolls the event back with a duplicate promotion code", async () => {
    const body = createPromotionSchema.parse({
      code: "DUP",
      applicationMethod: {
        type: "percentage",
        targetType: "order",
        value: 5,
      },
    });
    await createPromotionForStore(db, storeId, body);
    await expect(createPromotionForStore(db, storeId, body)).rejects.toMatchObject(
      { type: "duplicate_error" }
    );

    const events = await eventTypes();
    expect(events).toEqual(["promotion.created"]);
  });
});
