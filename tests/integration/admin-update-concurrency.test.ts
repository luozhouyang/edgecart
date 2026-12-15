import { beforeEach, describe, expect, test } from "vitest";
import {
  createCampaignForStore,
  createCategoryForStore,
  createCollectionForStore,
  createCustomerForStore,
  createPromotionForStore,
  updateCampaignForStore,
  updateCategoryForStore,
  updateCollectionForStore,
  updateCustomerForStore,
  updatePromotionForStore,
  outboxEvent,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { eq } from "drizzle-orm";
import { createPromotionSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
});

describe("admin update optimistic concurrency", () => {
  test("rejects stale customer tokens and accepts the current version", async () => {
    const customer = await createCustomerForStore(db, storeId, {
      email: "cas@example.com",
      addresses: [],
    } as never);
    const stale = customer.updatedAt;

    const first = await updateCustomerForStore(db, storeId, customer.id, {
      firstName: "First",
      updatedAt: stale,
    });
    expect(first.firstName).toBe("First");

    await expect(
      updateCustomerForStore(db, storeId, customer.id, {
        firstName: "Second",
        updatedAt: stale,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const current = await updateCustomerForStore(db, storeId, customer.id, {
      firstName: "Second",
      updatedAt: first.updatedAt,
    });
    expect(current.firstName).toBe("Second");

    const events = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.storeId, storeId));
    expect(
      events.filter((event) => event.eventType === "customer.updated")
    ).toHaveLength(2);
  });

  test("rejects stale category and collection tokens", async () => {
    const category = await createCategoryForStore(db, storeId, {
      name: "CAS category",
    } as never);
    const staleCategory = category.updatedAt;
    await updateCategoryForStore(db, storeId, category.id, {
      name: "CAS category one",
      updatedAt: staleCategory,
    });
    await expect(
      updateCategoryForStore(db, storeId, category.id, {
        name: "CAS category two",
        updatedAt: staleCategory,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const collection = await createCollectionForStore(db, storeId, {
      title: "CAS collection",
    } as never);
    const staleCollection = collection.updatedAt;
    await updateCollectionForStore(db, storeId, collection.id, {
      title: "CAS collection one",
      updatedAt: staleCollection,
    });
    await expect(
      updateCollectionForStore(db, storeId, collection.id, {
        title: "CAS collection two",
        updatedAt: staleCollection,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const events = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.storeId, storeId));
    expect(
      events.filter((event) => event.eventType === "category.updated")
    ).toHaveLength(1);
    expect(
      events.filter((event) => event.eventType === "collection.updated")
    ).toHaveLength(1);
  });

  test("rejects stale campaign and promotion tokens", async () => {
    const campaign = await createCampaignForStore(db, storeId, {
      name: "CAS campaign",
    });
    const staleCampaign = campaign.updatedAt;
    await updateCampaignForStore(db, storeId, campaign.id, {
      name: "CAS campaign one",
      updatedAt: staleCampaign,
    });
    await expect(
      updateCampaignForStore(db, storeId, campaign.id, {
        name: "CAS campaign two",
        updatedAt: staleCampaign,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const promotion = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "CAS10",
        status: "active",
        campaignId: campaign.id,
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );
    const stalePromotion = promotion.updatedAt;
    await updatePromotionForStore(db, storeId, promotion.id, {
      status: "inactive",
      updatedAt: stalePromotion,
    });
    await expect(
      updatePromotionForStore(db, storeId, promotion.id, {
        status: "draft",
        updatedAt: stalePromotion,
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });
});
