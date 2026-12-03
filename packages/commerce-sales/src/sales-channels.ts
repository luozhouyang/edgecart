import { and, asc, count, desc, eq, inArray, isNull, like } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  inChunks,
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  optionalBoolean,
  optionalMetadata,
  optionalString,
  requiredString,
  toSalesChannelDTO,
  salesChannel,
  store,
} from "@edgecart/commerce-core";
import type {
  Metadata,
  ListParams,
  CommerceDatabase,
  SalesChannelDTO,
  SalesChannelRow,
} from "@edgecart/commerce-core";
import { assertRequestObject } from "./_request";

export interface SalesChannelListResult {
  salesChannels: SalesChannelDTO[];
  count: number;
}

/** Raw sales channel create payload; untrusted, so every field is optional. */
export interface CreateSalesChannelRequest {
  name?: string;
  description?: string;
  is_disabled?: boolean;
  metadata?: Metadata;
}

export async function listSalesChannelsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<SalesChannelListResult> {
  const conditions: SQL[] = [
    eq(salesChannel.storeId, storeId),
    isNull(salesChannel.deletedAt),
  ];

  if (params.q) {
    conditions.push(like(salesChannel.name, `%${params.q}%`));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(salesChannel)
    .where(where);

  const orderColumn =
    params.order?.field === "name"
      ? salesChannel.name
      : params.order?.field === "updated_at"
        ? salesChannel.updatedAt
        : salesChannel.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(salesChannel)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    salesChannels: rows.map(toSalesChannelDTO),
    count: Number(value),
  };
}

export async function createSalesChannelForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateSalesChannelRequest
): Promise<SalesChannelDTO> {
  const input = parseCreateSalesChannelInput(body);
  const channelId = newId(ID_PREFIX.salesChannel);

  try {
    await db.insert(salesChannel).values({
      id: channelId,
      storeId,
      name: input.name,
      description: input.description ?? null,
      isDisabled: input.isDisabled,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        `A sales channel named "${input.name}" already exists`
      );
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(salesChannel)
    .where(eq(salesChannel.id, channelId))
    .limit(1);

  return toSalesChannelDTO(row!);
}

/**
 * Storefront keys need a channel. Creates "Default" lazily if the store has
 * none and points `store.default_sales_channel_id` at it.
 *
 * Enabled channels are preferred: binding a publishable key to a disabled
 * channel authenticates but resolves to zero sales channels, and storefront
 * reads fail closed with no visible reason.
 */
export async function ensureDefaultSalesChannel(
  db: CommerceDatabase,
  storeId: string
): Promise<SalesChannelRow> {
  const [existing] = await db
    .select()
    .from(salesChannel)
    .where(
      and(
        eq(salesChannel.storeId, storeId),
        eq(salesChannel.isDisabled, false),
        isNull(salesChannel.deletedAt)
      )
    )
    .orderBy(asc(salesChannel.createdAt), asc(salesChannel.id))
    .limit(1);

  let channel = existing;

  if (!channel) {
    try {
      await db.insert(salesChannel).values({
        id: newId(ID_PREFIX.salesChannel),
        storeId,
        name: "Default",
      });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }

    const [created] = await db
      .select()
      .from(salesChannel)
      .where(
        and(
          eq(salesChannel.storeId, storeId),
          eq(salesChannel.name, "Default"),
          isNull(salesChannel.deletedAt)
        )
      )
      .limit(1);
    channel = created;
  }

  if (!channel) {
    throw new CommerceError(
      "unexpected_state",
      "Could not create a default sales channel"
    );
  }

  await db
    .update(store)
    .set({ defaultSalesChannelId: channel.id })
    .where(
      and(eq(store.id, storeId), isNull(store.defaultSalesChannelId))
    );

  return channel;
}

export async function assertSalesChannelsForStore(
  db: CommerceDatabase,
  storeId: string,
  channelIds: string[]
): Promise<SalesChannelRow[]> {
  const ids = Array.from(new Set(channelIds));
  if (ids.length === 0) {
    return [];
  }

  const rows = await inChunks(ids, (part) =>
    db
      .select()
      .from(salesChannel)
      .where(
        and(
          eq(salesChannel.storeId, storeId),
          inArray(salesChannel.id, part),
          isNull(salesChannel.deletedAt)
        )
      )
  );

  if (rows.length !== ids.length) {
    throw new CommerceError("invalid_data", "Unknown sales channel");
  }

  return rows;
}

function parseCreateSalesChannelInput(input: CreateSalesChannelRequest): {
  name: string;
  description?: string;
  isDisabled: boolean;
  metadata?: Metadata;
} {
  assertRequestObject(input);
  const name = requiredString(input, "name", { maxLength: 200 });
  const description = optionalString(input, "description");
  const metadata = optionalMetadata(input, "metadata");

  return {
    name,
    ...(description !== undefined ? { description } : {}),
    isDisabled: optionalBoolean(input, "is_disabled") ?? false,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}
