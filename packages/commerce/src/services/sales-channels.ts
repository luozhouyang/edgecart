import { and, asc, count, desc, eq, inArray, isNull, like } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { inChunks } from "../common/chunks";
import { CommerceError, isUniqueViolation } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import type { Metadata } from "../common/metadata";
import type { ListParams } from "../common/pagination";
import {
  expectObject,
  optionalBoolean,
  optionalMetadata,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toSalesChannelDTO,
  type SalesChannelDTO,
  type SalesChannelRow,
} from "../dto/sales-channel";
import { salesChannel } from "../schema/sales-channel";
import { store } from "../schema/store";

export interface SalesChannelListResult {
  salesChannels: SalesChannelDTO[];
  count: number;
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
  body: unknown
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

function parseCreateSalesChannelInput(input: unknown): {
  name: string;
  description?: string;
  isDisabled: boolean;
  metadata?: Metadata;
} {
  const body = expectObject(input);
  const name = requiredString(body, "name", { maxLength: 200 });
  const description = optionalString(body, "description");
  const metadata = optionalMetadata(body);

  return {
    name,
    ...(description !== undefined ? { description } : {}),
    isDisabled: optionalBoolean(body, "is_disabled") ?? false,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}
