import { CommerceError, ID_PREFIX, isUniqueViolation, newId, pluginPublisher, pluginPublisherKey, toPluginPublisherDTO, toPluginPublisherKeyDTO, type CommerceDatabase, type PluginPublisherRow } from "@edgecart/commerce-core";
import type { PluginPublisherDTO, PluginPublisherKeyDTO } from "@edgecart/contract";
import { and, desc, eq, isNull } from "drizzle-orm";
import { validatePublisherPublicKey } from "./signatures";

export const PUBLISHER_API_KEY_SCHEME = "ec_sk_";
export const PUBLISHER_API_KEY_PREFIX_LENGTH = 8;

const PUBLISHER_NAME_MAX = 100;
const PUBLISHER_EMAIL_MAX = 320;
const PUBLISHER_HOMEPAGE_MAX = 500;
const PUBLISHER_PUBLIC_KEY_MAX = 200;
const PUBLISHER_KEY_NAME_MAX = 100;
const API_KEY_PATTERN = /^ec_sk_[A-Za-z0-9_-]{43}$/;

function requiredString(
  value: string | undefined,
  field: string,
  maxLength: number
): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a non-empty string`
    );
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be at most ${maxLength} characters`
    );
  }
  return trimmed;
}

function optionalString(
  value: string | null | undefined,
  field: string,
  maxLength: number
): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be at most ${maxLength} characters`
    );
  }
  return trimmed;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** True when the raw value has the shape of an EdgeCart publisher key. */
export function isPublisherApiKey(value: string): boolean {
  return API_KEY_PATTERN.test(value);
}

/** Generates `ec_sk_` plus 43 base64url characters (32 random bytes). */
export function generatePublisherApiKey(): string {
  return `${PUBLISHER_API_KEY_SCHEME}${randomBase64Url(32)}`;
}

/** The non-secret prefix shown in the admin UI. */
export function publisherApiKeyPrefix(rawKey: string): string {
  return rawKey.slice(0, PUBLISHER_API_KEY_PREFIX_LENGTH);
}

/** Only the SHA-256 hex digest of a raw key is persisted. */
export async function hashPublisherApiKey(rawKey: string): Promise<string> {
  return await sha256Hex(rawKey);
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[a-f0-9]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Compares two digests without an early exit. The database lookup itself is an
 * indexed equality, but re-checking the digest keeps verification independent
 * of row-fetch timing.
 */
function constantTimeDigestEqual(left: string, right: string): boolean {
  const leftBytes = hexToBytes(left);
  const rightBytes = hexToBytes(right);
  if (!leftBytes || !rightBytes) return false;
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }
  return difference === 0;
}

export interface CreatePluginPublisherInput {
  name: string;
  email?: string | null;
  homepage?: string | null;
  publicKey: string;
}

export async function createPluginPublisher(
  db: CommerceDatabase,
  input: CreatePluginPublisherInput
): Promise<PluginPublisherDTO> {
  const name = requiredString(input.name, "name", PUBLISHER_NAME_MAX);
  const email = optionalString(input.email, "email", PUBLISHER_EMAIL_MAX);
  const homepage = optionalString(
    input.homepage,
    "homepage",
    PUBLISHER_HOMEPAGE_MAX
  );
  const publicKey = requiredString(
    input.publicKey,
    "public_key",
    PUBLISHER_PUBLIC_KEY_MAX
  );
  try {
    await validatePublisherPublicKey(publicKey);
  } catch {
    throw new CommerceError(
      "invalid_data",
      "public_key must be a base64 SPKI Ed25519 key"
    );
  }

  const id = newId(ID_PREFIX.pluginPublisher);
  try {
    await db.insert(pluginPublisher).values({
      id,
      name,
      email,
      homepage,
      publicKey,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        `Publisher name already exists: ${name}`
      );
    }
    throw error;
  }

  return toPluginPublisherDTO(await getPluginPublisherRow(db, id));
}

export async function listPluginPublishers(
  db: CommerceDatabase
): Promise<PluginPublisherDTO[]> {
  const rows = await db
    .select()
    .from(pluginPublisher)
    .orderBy(desc(pluginPublisher.createdAt));
  return rows.map(toPluginPublisherDTO);
}

export async function getPluginPublisherRow(
  db: CommerceDatabase,
  publisherId: string
): Promise<PluginPublisherRow> {
  const [row] = await db
    .select()
    .from(pluginPublisher)
    .where(eq(pluginPublisher.id, publisherId))
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Plugin publisher not found");
  }
  return row;
}

export async function getPluginPublisher(
  db: CommerceDatabase,
  publisherId: string
): Promise<PluginPublisherDTO> {
  return toPluginPublisherDTO(await getPluginPublisherRow(db, publisherId));
}

/**
 * Suspends a publisher. Existing releases stay where they are, but key
 * verification and new publishes stop until the publisher is active again.
 * (Reactivation is intentionally not exposed by the admin API in this
 * iteration.)
 */
export async function suspendPluginPublisher(
  db: CommerceDatabase,
  publisherId: string
): Promise<PluginPublisherDTO> {
  const row = await getPluginPublisherRow(db, publisherId);
  if (row.status === "suspended") return toPluginPublisherDTO(row);
  await db
    .update(pluginPublisher)
    .set({ status: "suspended" })
    .where(eq(pluginPublisher.id, publisherId));
  return await getPluginPublisher(db, publisherId);
}

export interface CreatedPublisherKey {
  /** Raw key, returned exactly once; only its hash is stored. */
  key: string;
  publisherKey: PluginPublisherKeyDTO;
}

export async function createPluginPublisherKey(
  db: CommerceDatabase,
  publisherId: string,
  name: string | undefined
): Promise<CreatedPublisherKey> {
  await getPluginPublisherRow(db, publisherId);
  const keyName = requiredString(name, "name", PUBLISHER_KEY_NAME_MAX);

  const rawKey = generatePublisherApiKey();
  const keyHash = await hashPublisherApiKey(rawKey);
  const id = newId(ID_PREFIX.pluginPublisherKey);
  try {
    await db.insert(pluginPublisherKey).values({
      id,
      publisherId,
      name: keyName,
      keyHash,
      prefix: publisherApiKeyPrefix(rawKey),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      // A 256-bit digest collision is not a realistic retry case; surface it.
      throw new CommerceError(
        "duplicate_error",
        "Publisher key conflicted; retry key creation"
      );
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(pluginPublisherKey)
    .where(eq(pluginPublisherKey.id, id))
    .limit(1);
  return { key: rawKey, publisherKey: toPluginPublisherKeyDTO(row) };
}

export async function listPluginPublisherKeys(
  db: CommerceDatabase,
  publisherId: string,
  options: { activeOnly?: boolean } = {}
): Promise<PluginPublisherKeyDTO[]> {
  await getPluginPublisherRow(db, publisherId);
  const conditions = [eq(pluginPublisherKey.publisherId, publisherId)];
  if (options.activeOnly) {
    conditions.push(isNull(pluginPublisherKey.revokedAt));
  }
  const rows = await db
    .select()
    .from(pluginPublisherKey)
    .where(and(...conditions))
    .orderBy(desc(pluginPublisherKey.createdAt));
  return rows.map(toPluginPublisherKeyDTO);
}

export async function revokePluginPublisherKey(
  db: CommerceDatabase,
  publisherId: string,
  keyId: string
): Promise<PluginPublisherKeyDTO> {
  const [row] = await db
    .select()
    .from(pluginPublisherKey)
    .where(
      and(
        eq(pluginPublisherKey.id, keyId),
        eq(pluginPublisherKey.publisherId, publisherId)
      )
    )
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Publisher key not found");
  }
  if (!row.revokedAt) {
    await db
      .update(pluginPublisherKey)
      .set({ revokedAt: new Date() })
      .where(eq(pluginPublisherKey.id, keyId));
  }
  const [updated] = await db
    .select()
    .from(pluginPublisherKey)
    .where(eq(pluginPublisherKey.id, keyId))
    .limit(1);
  return toPluginPublisherKeyDTO(updated);
}

export type PublisherKeyVerification =
  | {
      status: "ok";
      publisher: PluginPublisherDTO;
      publisherKey: PluginPublisherKeyDTO;
    }
  | { status: "invalid" }
  | { status: "suspended"; publisher: PluginPublisherDTO };

/**
 * Resolves a bearer key to an active publisher.
 *
 * Keys have no expiry; revocation is explicit. The row is found by SHA-256
 * digest, so the raw key never reaches the database or logs. `last_used_at`
 * is updated best-effort and never fails the request.
 */
export async function verifyPublisherApiKey(
  db: CommerceDatabase,
  rawKey: string
): Promise<PublisherKeyVerification> {
  if (!isPublisherApiKey(rawKey)) return { status: "invalid" };
  const keyHash = await hashPublisherApiKey(rawKey);
  const [row] = await db
    .select({
      publisher: pluginPublisher,
      key: pluginPublisherKey,
    })
    .from(pluginPublisherKey)
    .innerJoin(
      pluginPublisher,
      eq(pluginPublisherKey.publisherId, pluginPublisher.id)
    )
    .where(eq(pluginPublisherKey.keyHash, keyHash))
    .limit(1);
  if (!row || !constantTimeDigestEqual(row.key.keyHash, keyHash)) {
    return { status: "invalid" };
  }
  if (row.key.revokedAt) return { status: "invalid" };
  if (row.publisher.status !== "active") {
    return {
      status: "suspended",
      publisher: toPluginPublisherDTO(row.publisher),
    };
  }

  try {
    await db
      .update(pluginPublisherKey)
      .set({ lastUsedAt: new Date() })
      .where(eq(pluginPublisherKey.id, row.key.id));
  } catch (error) {
    console.error("Failed to update publisher key last_used_at", error);
  }

  return {
    status: "ok",
    publisher: toPluginPublisherDTO(row.publisher),
    publisherKey: toPluginPublisherKeyDTO(row.key),
  };
}
