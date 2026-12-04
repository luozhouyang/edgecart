import {
  newId,
  ID_PREFIX,
  campaign,
  isUniqueViolation,
  CommerceError,
  toCampaignDTO,
  outboxEvent,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { CampaignDTO } from "@edgecart/contract";
import type { CreateCampaignInput } from "@edgecart/api-schemas";
import { and, eq, isNull, asc } from "drizzle-orm";

// ---------------------------------------------------------------------------
// campaigns
// ---------------------------------------------------------------------------

export async function createCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateCampaignInput
): Promise<CampaignDTO> {
  const id = newId(ID_PREFIX.campaign);

  try {
    await db.batch([
      db.insert(campaign).values({
        id,
        storeId,
        name: input.name,
        description: input.description ?? null,
        campaignIdentifier: input.campaignIdentifier ?? null,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        budgetType: input.budget?.type ?? null,
        budgetLimit: input.budget?.limit ?? null,
        metadata: input.metadata ?? null,
      }),
      // Medusa parity (v2.22.7): promotion and campaign changes are
      // observable by subscribers. The event shares the write batch so a
      // committed campaign always has a delivery trigger.
      db.insert(outboxEvent).values({
        id: newId(ID_PREFIX.outboxEvent),
        storeId,
        eventType: "campaign.created",
        aggregateType: "campaign",
        aggregateId: id,
        payload: {
          id,
          name: input.name,
          campaign_identifier: input.campaignIdentifier ?? null,
        },
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Campaign identifier already exists"
      );
    }
    throw error;
  }

  return await getCampaignForStore(db, storeId, id);
}

export async function listCampaignsForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<CampaignDTO[]> {
  const rows = await db
    .select()
    .from(campaign)
    .where(and(eq(campaign.storeId, storeId), isNull(campaign.deletedAt)))
    .orderBy(asc(campaign.createdAt));

  return rows.map(toCampaignDTO);
}

export async function getCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<CampaignDTO> {
  const [row] = await db
    .select()
    .from(campaign)
    .where(
      and(
        eq(campaign.id, id),
        eq(campaign.storeId, storeId),
        isNull(campaign.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Campaign not found");
  }

  return toCampaignDTO(row);
}

export async function deleteCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getCampaignForStore(db, storeId, id);
  await db.batch([
    db
      .update(campaign)
      .set({ deletedAt: new Date() })
      .where(and(eq(campaign.id, id), eq(campaign.storeId, storeId))),
    db.insert(outboxEvent).values({
      id: newId(ID_PREFIX.outboxEvent),
      storeId,
      eventType: "campaign.deleted",
      aggregateType: "campaign",
      aggregateId: id,
      payload: { id },
    }),
  ]);
}
