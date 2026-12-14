import {
  newId,
  ID_PREFIX,
  campaign,
  isUniqueViolation,
  CommerceError,
  mergeMetadata,
  toCampaignDTO,
  outboxEvent,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { CampaignDTO, UpdateCampaignRequest } from "@edgecart/contract";
import type { CreateCampaignInput } from "@edgecart/api-schemas";
import type { BatchItem } from "drizzle-orm/batch";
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

export async function updateCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  input: UpdateCampaignRequest
): Promise<CampaignDTO> {
  const existing = await getCampaignForStore(db, storeId, id);

  const used = input.budgetUsed ?? existing.budget?.used ?? 0;
  const limit =
    input.budgetLimit !== undefined
      ? input.budgetLimit
      : existing.budget?.limit ?? null;
  if (limit !== null && used > limit) {
    throw new CommerceError(
      "invalid_data",
      "budgetUsed cannot exceed budgetLimit"
    );
  }

  const budgetType =
    input.budgetType !== undefined
      ? input.budgetType
      : existing.budget?.type ?? null;
  if (
    input.budgetLimit !== undefined &&
    input.budgetLimit !== null &&
    !budgetType
  ) {
    throw new CommerceError(
      "invalid_data",
      "budgetType is required when setting a budget limit"
    );
  }

  const parseDate = (value: string | null): Date | null =>
    value === null ? null : new Date(value);

  const startsAt =
    input.startsAt !== undefined
      ? parseDate(input.startsAt)
      : existing.startsAt
        ? new Date(existing.startsAt)
        : null;
  const endsAt =
    input.endsAt !== undefined
      ? parseDate(input.endsAt)
      : existing.endsAt
        ? new Date(existing.endsAt)
        : null;

  if (startsAt && endsAt && endsAt <= startsAt) {
    throw new CommerceError("invalid_data", "endsAt must be after startsAt");
  }

  const patch: Partial<typeof campaign.$inferInsert> = {};

  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) {
    patch.description = input.description || null;
  }
  if (input.campaignIdentifier !== undefined) {
    patch.campaignIdentifier = input.campaignIdentifier || null;
  }
  if (input.budgetType !== undefined) patch.budgetType = input.budgetType;
  if (input.budgetLimit !== undefined) patch.budgetLimit = input.budgetLimit;
  if (input.budgetUsed !== undefined) patch.budgetUsed = input.budgetUsed;
  if (input.startsAt !== undefined) patch.startsAt = startsAt;
  if (input.endsAt !== undefined) patch.endsAt = endsAt;
  if (input.metadata !== undefined) {
    patch.metadata = mergeMetadata(existing.metadata, input.metadata);
  }

  if (Object.keys(patch).length === 0) {
    return existing;
  }

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(campaign)
      .set(patch)
      .where(and(eq(campaign.storeId, storeId), eq(campaign.id, id))),
    db.insert(outboxEvent).values({
      id: newId(ID_PREFIX.outboxEvent),
      storeId,
      eventType: "campaign.updated",
      aggregateType: "campaign",
      aggregateId: id,
      payload: {
        id,
        name: input.name ?? existing.name,
        campaign_identifier:
          input.campaignIdentifier !== undefined
            ? input.campaignIdentifier
            : existing.campaignIdentifier,
      },
    }),
  ];

  try {
    const [firstStatement, ...restStatements] = statements;
    await db.batch([firstStatement!, ...restStatements]);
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
