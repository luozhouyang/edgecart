import type { Metadata, MetadataValue } from "@edgecart/contract";
import {
  parseSemver,
  signReleasePayload,
  stableStringify,
  verifyReleaseSignature,
} from "@edgecart/plugin-sdk";
import { contractError } from "./errors";

export const MARKETPLACE_REVOCATIONS_VERSION = 1 as const;
export const MARKETPLACE_REVOCATIONS_KIND =
  "edgecart.marketplace.revocations" as const;
export const MARKETPLACE_MAX_REVOCATION_EVENTS = 100;

export type MarketplaceRevocationAction =
  | "yank"
  | "reinstate"
  | "takedown"
  | "publisher_suspend"
  | "publisher_reinstate";

export type MarketplaceRevocationEvent = {
  seq: number;
  event_id: string;
  action: MarketplaceRevocationAction;
  plugin_id: string;
  version: string;
  remote_release_id: string;
  reason_code?: string;
  reason?: string;
  effective_at: string;
};

export type MarketplaceRevocationBatch = {
  v: 1;
  kind: "edgecart.marketplace.revocations";
  marketplace: string;
  /** Feed epoch. A higher epoch supersedes every sequence in older epochs. */
  epoch: number;
  from_cursor: number;
  next_cursor: number;
  reset: boolean;
  events: MarketplaceRevocationEvent[];
  issued_at: string;
  key_id: string;
};

const ACTIONS: ReadonlySet<string> = new Set<MarketplaceRevocationAction>([
  "yank",
  "reinstate",
  "takedown",
  "publisher_suspend",
  "publisher_reinstate",
]);

function isRevocationAction(
  value: MetadataValue
): value is MarketplaceRevocationAction {
  return typeof value === "string" && ACTIONS.has(value);
}
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const KEY_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function isRecord(value: MetadataValue | undefined): value is Metadata {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(
  object: Metadata,
  field: string,
  maxLength = 500
): string {
  const value = object[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    contractError("invalid_revocations", `${field} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    contractError(
      "invalid_revocations",
      `${field} must be at most ${maxLength} characters`
    );
  }
  return trimmed;
}

function optionalString(
  object: Metadata,
  field: string,
  maxLength = 500
): string | undefined {
  const value = object[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    contractError("invalid_revocations", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > maxLength) {
    contractError(
      "invalid_revocations",
      `${field} must be at most ${maxLength} characters`
    );
  }
  return trimmed;
}

function nonNegativeInteger(
  object: Metadata,
  field: string
): number {
  const value = object[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    contractError(
      "invalid_revocations",
      `${field} must be a non-negative integer`
    );
  }
  return value;
}

function requiredIsoDate(
  object: Metadata,
  field: string
): string {
  const value = requiredString(object, field, 40);
  if (!ISO_DATE_RE.test(value) || Number.isNaN(Date.parse(value))) {
    contractError(
      "invalid_revocations",
      `${field} must be an RFC 3339 UTC date`
    );
  }
  return value;
}

function parseEvent(input: MetadataValue): MarketplaceRevocationEvent {
  if (!isRecord(input)) {
    contractError("invalid_revocations", "event must be an object");
  }
  const allowed = new Set([
    "seq",
    "event_id",
    "action",
    "plugin_id",
    "version",
    "remote_release_id",
    "reason_code",
    "reason",
    "effective_at",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      contractError("invalid_revocations", `event.${key} is unknown`);
    }
  }
  const seq = nonNegativeInteger(input, "seq");
  if (seq === 0) {
    contractError("invalid_revocations", "event.seq must be positive");
  }
  const action = input.action;
  if (!isRevocationAction(action)) {
    contractError("invalid_revocations", "event.action is invalid");
  }
  const version = requiredString(input, "version", 64);
  if (!parseSemver(version)) {
    contractError("invalid_revocations", "event.version must be SemVer");
  }
  return {
    seq,
    event_id: requiredString(input, "event_id", 128),
    action,
    plugin_id: requiredString(input, "plugin_id", 128),
    version,
    remote_release_id: requiredString(input, "remote_release_id", 128),
    ...(optionalString(input, "reason_code", 64) !== undefined
      ? { reason_code: optionalString(input, "reason_code", 64)! }
      : {}),
    ...(optionalString(input, "reason", 500) !== undefined
      ? { reason: optionalString(input, "reason", 500)! }
      : {}),
    effective_at: requiredIsoDate(input, "effective_at"),
  };
}

export function parseMarketplaceRevocationBatch(
  input: MetadataValue
): MarketplaceRevocationBatch {
  if (!isRecord(input)) {
    contractError("invalid_revocations", "revocation batch must be an object");
  }
  const allowed = new Set([
    "v",
    "kind",
    "marketplace",
    "epoch",
    "from_cursor",
    "next_cursor",
    "reset",
    "events",
    "issued_at",
    "key_id",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      contractError("invalid_revocations", `batch.${key} is unknown`);
    }
  }
  if (input.v !== MARKETPLACE_REVOCATIONS_VERSION) {
    contractError("invalid_revocations", "batch.v must be 1");
  }
  if (input.kind !== MARKETPLACE_REVOCATIONS_KIND) {
    contractError(
      "invalid_revocations",
      `batch.kind must be ${MARKETPLACE_REVOCATIONS_KIND}`
    );
  }
  const epoch = nonNegativeInteger(input, "epoch");
  const fromCursor = nonNegativeInteger(input, "from_cursor");
  const nextCursor = nonNegativeInteger(input, "next_cursor");
  if (nextCursor < fromCursor) {
    contractError(
      "invalid_revocations",
      "batch.next_cursor must be >= from_cursor"
    );
  }
  if (typeof input.reset !== "boolean") {
    contractError("invalid_revocations", "batch.reset must be a boolean");
  }
  if (!Array.isArray(input.events)) {
    contractError("invalid_revocations", "batch.events must be an array");
  }
  if (input.events.length > MARKETPLACE_MAX_REVOCATION_EVENTS) {
    contractError(
      "invalid_revocations",
      `batch.events must have at most ${MARKETPLACE_MAX_REVOCATION_EVENTS} entries`
    );
  }
  const events = input.events.map(parseEvent);
  for (let index = 1; index < events.length; index += 1) {
    if (events[index].seq <= events[index - 1].seq) {
      contractError(
        "invalid_revocations",
        "batch.events must be ordered by increasing seq"
      );
    }
  }
  if (events.length > 0 && events[events.length - 1].seq > nextCursor) {
    contractError(
      "invalid_revocations",
      "batch.next_cursor must cover every event"
    );
  }
  const keyId = requiredString(input, "key_id", 128);
  if (!KEY_ID_RE.test(keyId)) {
    contractError("invalid_revocations", "batch.key_id is invalid");
  }
  return {
    v: MARKETPLACE_REVOCATIONS_VERSION,
    kind: MARKETPLACE_REVOCATIONS_KIND,
    marketplace: requiredString(input, "marketplace", 500),
    epoch,
    from_cursor: fromCursor,
    next_cursor: nextCursor,
    reset: input.reset,
    events,
    issued_at: requiredIsoDate(input, "issued_at"),
    key_id: keyId,
  };
}

export function canonicalMarketplaceRevocationBatch(
  batch: MarketplaceRevocationBatch
): string {
  return stableStringify(batch);
}

export async function signMarketplaceRevocationBatch(
  privateKeyBase64: string,
  batch: MarketplaceRevocationBatch
): Promise<string> {
  const parsed = parseMarketplaceRevocationBatch(batch);
  return await signReleasePayload(
    privateKeyBase64,
    canonicalMarketplaceRevocationBatch(parsed)
  );
}

export async function verifyMarketplaceRevocationBatch(
  publicKeyBase64: string,
  batch: MarketplaceRevocationBatch,
  signatureBase64: string
): Promise<boolean> {
  try {
    const parsed = parseMarketplaceRevocationBatch(batch);
    return await verifyReleaseSignature(
      publicKeyBase64,
      canonicalMarketplaceRevocationBatch(parsed),
      signatureBase64
    );
  } catch {
    return false;
  }
}
