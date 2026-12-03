import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  inChunks,
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  optionalEnum,
  requiredString,
  toApiKeyDTO,
  API_KEY_TYPES,
  apiKey,
  publishableApiKeySalesChannel,
  salesChannel,
  store,
} from "@edgecart/commerce-core";
import type {
  ListParams,
  CommerceDatabase,
  ApiKeyCreatedDTO,
  ApiKeyDTO,
  ApiKeyType,
} from "@edgecart/commerce-core";

import { assertSalesChannelsForStore, ensureDefaultSalesChannel } from "./sales-channels";
import { assertRequestObject } from "./_request";

export interface ApiKeyListResult {
  apiKeys: ApiKeyDTO[];
  count: number;
}

/** Raw API key create payload; untrusted, so every field is optional. */
export interface CreateApiKeyRequest {
  title?: string;
  type?: ApiKeyType;
  sales_channel_ids?: string[];
}

export interface AuthenticatedPublishableKey {
  apiKeyId: string;
  storeId: string;
  salesChannelIds: string[];
}

/**
 * Tokens are stored as a deterministic SHA-256 hash so authentication is a
 * single indexed lookup. The per-key salt is kept for future HMAC upgrades.
 */
async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token)
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function randomToken(kind: "pk" | "sk"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const encoded = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${kind}_${encoded}`;
}

export async function createApiKeyForStore(
  db: CommerceDatabase,
  storeId: string,
  userId: string,
  body: CreateApiKeyRequest
): Promise<ApiKeyCreatedDTO> {
  const input = parseCreateApiKeyInput(body);

  let salesChannelIds: string[];
  if (input.salesChannelIds.length > 0) {
    const channels = await assertSalesChannelsForStore(
      db,
      storeId,
      input.salesChannelIds
    );
    salesChannelIds = channels.map((channel) => channel.id);
  } else {
    const channel = await ensureDefaultSalesChannel(db, storeId);
    salesChannelIds = [channel.id];
  }

  const kind = input.type === "secret" ? "sk" : "pk";
  const rawToken = randomToken(kind);
  const token = await hashToken(rawToken);
  const salt = randomHex(16);
  const keyId = newId(ID_PREFIX.apiKey);

  try {
    const statements: BatchItem<"sqlite">[] = [
      db.insert(apiKey).values({
        id: keyId,
        storeId,
        token,
        salt,
        redacted: `${kind}_...${rawToken.slice(-4)}`,
        // Publishable tokens are public by design; keep the raw value so the
        // storefront can receive it without an admin session.
        publicToken: kind === "pk" ? rawToken : null,
        title: input.title,
        type: input.type,
        createdBy: userId,
      }),
    ];

    for (const channelId of salesChannelIds) {
      statements.push(
        db.insert(publishableApiKeySalesChannel).values({
          apiKeyId: keyId,
          salesChannelId: channelId,
        })
      );
    }

    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "database_error",
        "Could not create a unique API key"
      );
    }
    throw error;
  }

  await db
    .update(store)
    .set({ defaultSalesChannelId: salesChannelIds[0] })
    .where(
      and(eq(store.id, storeId), isNull(store.defaultSalesChannelId))
    );

  const [row] = await db
    .select()
    .from(apiKey)
    .where(eq(apiKey.id, keyId))
    .limit(1);

  return {
    ...toApiKeyDTO(row!, salesChannelIds),
    token: rawToken,
  };
}

export async function listApiKeysForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { type?: ApiKeyType } = {}
): Promise<ApiKeyListResult> {
  const conditions: SQL[] = [
    eq(apiKey.storeId, storeId),
    isNull(apiKey.deletedAt),
  ];

  if (filters.type) {
    conditions.push(eq(apiKey.type, filters.type));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(apiKey)
    .where(where);

  const orderColumn =
    params.order?.field === "title"
      ? apiKey.title
      : params.order?.field === "updated_at"
        ? apiKey.updatedAt
        : apiKey.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(apiKey)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const channels = await loadKeyChannels(
    db,
    rows.map((row) => row.id)
  );

  return {
    apiKeys: rows.map((row) =>
      toApiKeyDTO(row, channels.get(row.id) ?? [])
    ),
    count: Number(value),
  };
}

export async function deleteApiKeyForStore(
  db: CommerceDatabase,
  storeId: string,
  keyId: string
): Promise<string> {
  const [row] = await db
    .select({ id: apiKey.id })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.id, keyId),
        eq(apiKey.storeId, storeId),
        isNull(apiKey.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "API key not found");
  }

  await db.batch([
    db
      .delete(publishableApiKeySalesChannel)
      .where(eq(publishableApiKeySalesChannel.apiKeyId, keyId)),
    db
      .update(apiKey)
      .set({ deletedAt: new Date(), revokedAt: new Date() })
      .where(and(eq(apiKey.id, keyId), eq(apiKey.storeId, storeId))),
  ]);

  return keyId;
}

export async function authenticatePublishableKey(
  db: CommerceDatabase,
  rawToken: string
): Promise<AuthenticatedPublishableKey> {
  const token = rawToken.trim();
  if (!token) {
    throw new CommerceError("unauthorized", "Missing API key");
  }

  const tokenHash = await hashToken(token);

  const [row] = await db
    .select()
    .from(apiKey)
    .where(
      and(
        eq(apiKey.token, tokenHash),
        eq(apiKey.type, "publishable"),
        isNull(apiKey.deletedAt),
        isNull(apiKey.revokedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("unauthorized", "Invalid API key");
  }

  const channels = await db
    .select({ salesChannelId: publishableApiKeySalesChannel.salesChannelId })
    .from(publishableApiKeySalesChannel)
    .innerJoin(
      salesChannel,
      eq(salesChannel.id, publishableApiKeySalesChannel.salesChannelId)
    )
    .where(
      and(
        eq(publishableApiKeySalesChannel.apiKeyId, row.id),
        eq(salesChannel.storeId, row.storeId),
        isNull(salesChannel.deletedAt),
        eq(salesChannel.isDisabled, false)
      )
    );

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  if (!row.lastUsedAt || row.lastUsedAt < oneHourAgo) {
    await db
      .update(apiKey)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKey.id, row.id));
  }

  return {
    apiKeyId: row.id,
    storeId: row.storeId,
    salesChannelIds: channels.map((channel) => channel.salesChannelId),
  };
}

async function loadKeyChannels(
  db: CommerceDatabase,
  keyIds: string[]
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (keyIds.length === 0) {
    return result;
  }

  const rows = await inChunks(keyIds, (part) =>
    db
      .select()
      .from(publishableApiKeySalesChannel)
      .where(inArray(publishableApiKeySalesChannel.apiKeyId, part))
  );

  for (const row of rows) {
    const list = result.get(row.apiKeyId) ?? [];
    list.push(row.salesChannelId);
    result.set(row.apiKeyId, list);
  }

  return result;
}

function parseCreateApiKeyInput(input: CreateApiKeyRequest): {
  title: string;
  type: ApiKeyType;
  salesChannelIds: string[];
} {
  assertRequestObject(input);
  const title = requiredString(input, "title", { maxLength: 200 });
  const type = optionalEnum(input, "type", API_KEY_TYPES) ?? "publishable";
  const salesChannelIds = parseStringArray(
    input.sales_channel_ids,
    "sales_channel_ids"
  );

  return { title, type, salesChannelIds };
}

function parseStringArray(value: string[] | undefined, field: string): string[] {
  if (value == null) {
    return [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be an array of strings`
    );
  }
  return Array.from(
    new Set(
      value
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}
