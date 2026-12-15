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
import {
  abortIfPreviousUpdateMissed,
  assertUpdatedAtFresh,
  nextUpdatedAt,
  rethrowUpdateCasError,
} from "../_cas";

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
  // Read the persisted row: the DTO hides the budget when budgetType is null,
  // but budgetUsed still applies once a budget is enabled again.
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

  const existing = toCampaignDTO(row);
  assertUpdatedAtFresh(
    input.updatedAt,
    existing.updatedAt,
    "Campaign changed concurrently; refresh and retry"
  );
  const persistedType = row.budgetType ?? null;
  const persistedLimit = row.budgetLimit ?? null;
  const persistedUsed = row.budgetUsed;

  const nextType =
    input.budgetType !== undefined ? input.budgetType : persistedType;
  const nextUsed = input.budgetUsed ?? persistedUsed;
  // A campaign without a budget type cannot retain a limit. Clearing the type
  // also clears the stored limit so re-enabling cannot resurrect an old cap.
  const nextLimit =
    nextType === null
      ? null
      : input.budgetLimit !== undefined
        ? input.budgetLimit
        : persistedLimit;

  if (
    input.budgetLimit !== undefined &&
    input.budgetLimit !== null &&
    nextType === null
  ) {
    throw new CommerceError(
      "invalid_data",
      "budgetType is required when setting a budget limit"
    );
  }

  if (nextType !== null && nextLimit !== null && nextUsed > nextLimit) {
    throw new CommerceError(
      "invalid_data",
      "budgetUsed cannot exceed budgetLimit"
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
  const budgetTouched =
    input.budgetType !== undefined ||
    input.budgetLimit !== undefined ||
    input.budgetUsed !== undefined;
  if (budgetTouched) {
    patch.budgetType = nextType;
    patch.budgetLimit = nextLimit;
    patch.budgetUsed = nextUsed;
  }
  if (input.startsAt !== undefined) patch.startsAt = startsAt;
  if (input.endsAt !== undefined) patch.endsAt = endsAt;
  if (input.metadata !== undefined) {
    patch.metadata = mergeMetadata(existing.metadata, input.metadata);
  }

  if (Object.keys(patch).length === 0) {
    return existing;
  }
  patch.updatedAt = nextUpdatedAt(existing.updatedAt);

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(campaign)
      .set(patch)
      .where(
        and(
          eq(campaign.storeId, storeId),
          eq(campaign.id, id),
          eq(campaign.updatedAt, new Date(existing.updatedAt))
        )
      ),
    abortIfPreviousUpdateMissed(db),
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
    rethrowUpdateCasError(
      error,
      "Campaign changed concurrently; refresh and retry"
    );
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
