import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import {
  campaign,
  createCampaignForStore,
  updateCampaignForStore,
} from "../../packages/commerce/src/index.ts";
import { createCampaignSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: any;
let storeId = "";
let campaignId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  const campaign = await createCampaignForStore(
    db,
    storeId,
    createCampaignSchema.parse({
      name: "Winter",
      budget: { type: "spend", limit: 10_000 },
    })
  );
  campaignId = campaign.id;
});

describe("updateCampaignForStore", () => {
  test("updates a campaign budget and window", async () => {
    const updated = await updateCampaignForStore(db, storeId, campaignId, {
      budgetLimit: 25_000,
      startsAt: "2026-12-01T00:00:00.000Z",
    });
    expect(updated.budget?.limit).toBe(25_000);
    expect(updated.startsAt).toBe("2026-12-01T00:00:00.000Z");
  });

  test("rejects an update that lowers the budget below usage", async () => {
    await expect(
      updateCampaignForStore(db, storeId, campaignId, {
        budgetUsed: 20_000,
        budgetLimit: 10_000,
      })
    ).rejects.toMatchObject({ type: "invalid_data", status: 400 });
  });

  test("enforces persisted usage when a budget is enabled later", async () => {
    const campaignWithoutBudget = await createCampaignForStore(
      db,
      storeId,
      createCampaignSchema.parse({ name: "Spring" })
    );

    const used = await updateCampaignForStore(
      db,
      storeId,
      campaignWithoutBudget.id,
      { budgetUsed: 20_000 }
    );
    expect(used.budget).toBeNull();

    await expect(
      updateCampaignForStore(db, storeId, campaignWithoutBudget.id, {
        budgetType: "spend",
        budgetLimit: 10_000,
      })
    ).rejects.toMatchObject({ type: "invalid_data", status: 400 });
  });

  test("clearing the budget type also clears the stored limit", async () => {
    const cleared = await updateCampaignForStore(
      db,
      storeId,
      campaignId,
      { budgetType: null }
    );
    expect(cleared.budget).toBeNull();

    const [row] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, campaignId))
      .limit(1);
    expect(row.budgetLimit).toBeNull();

    const reenabled = await updateCampaignForStore(
      db,
      storeId,
      campaignId,
      { budgetType: "spend" }
    );
    expect(reenabled.budget?.limit).toBeNull();
  });
});
