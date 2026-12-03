import {
  newId,
  ID_PREFIX,
  campaign,
  isUniqueViolation,
  CommerceError,
  toCampaignDTO,
  expectObject,
  optionalString,
  optionalMetadata,
  requiredString,
  optionalEnum,
  optionalNumber,
  outboxEvent,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, CampaignDTO } from "@edgecart/commerce-core";
import { and, eq, isNull, asc } from "drizzle-orm";

// ---------------------------------------------------------------------------
// campaigns
// ---------------------------------------------------------------------------

export async function createCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<CampaignDTO> {
  const input = parseCampaignInput(body);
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
    ] as never);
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
  ] as never);
}

// ---------------------------------------------------------------------------
// input parsing
// ---------------------------------------------------------------------------

function parseCampaignInput(input: unknown): {
  name: string;
  description?: string;
  campaignIdentifier?: string;
  startsAt?: Date;
  endsAt?: Date;
  budget?: { type: "spend" | "usage"; limit: number };
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const description = optionalString(body, "description", { maxLength: 500 });
  const campaignIdentifier = optionalString(body, "campaign_identifier", {
    maxLength: 120,
  });
  const startsAt = parseDate(body.starts_at, "starts_at");
  const endsAt = parseDate(body.ends_at, "ends_at");
  const metadata = optionalMetadata(body);
  const budget = parseBudget(body.budget);

  if (startsAt && endsAt && endsAt <= startsAt) {
    throw new CommerceError("invalid_data", "ends_at must be after starts_at");
  }

  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    ...(description !== undefined ? { description } : {}),
    ...(campaignIdentifier !== undefined ? { campaignIdentifier } : {}),
    ...(startsAt !== undefined ? { startsAt } : {}),
    ...(endsAt !== undefined ? { endsAt } : {}),
    ...(budget !== undefined ? { budget } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseBudget(input: unknown): {
  type: "spend" | "usage";
  limit: number;
} | undefined {
  if (input === undefined || input === null) {
    return undefined;
  }
  const body = expectObject(input, "budget");
  const type = optionalEnum(body, "type", ["spend", "usage"] as const);
  const limit = optionalNumber(body, "limit");
  if (!type || limit === undefined || !Number.isInteger(limit) || limit <= 0) {
    throw new CommerceError(
      "invalid_data",
      "budget requires type and a positive integer limit"
    );
  }
  return { type, limit };
}

function parseDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", `${field} must be an ISO date`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new CommerceError("invalid_data", `${field} must be an ISO date`);
  }
  return date;
}
