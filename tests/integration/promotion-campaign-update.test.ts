import { beforeEach, describe, expect, test } from "vitest";
import {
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
    ).rejects.toMatchObject({ type: "invalid_data" });
  });
});
