import {
  signReleasePayload,
  stableStringify,
  verifyReleaseSignature,
} from "@edgecart/plugin-sdk";

import { contractError } from "./errors";

export const MARKETPLACE_CHECKPOINT_VERSION = 1 as const;
export const MARKETPLACE_CHECKPOINT_KIND =
  "edgecart.marketplace.checkpoint" as const;

export interface MarketplaceTransparencyCheckpoint {
  v: 1;
  kind: "edgecart.marketplace.checkpoint";
  marketplace: string;
  tree_size: number;
  last_entry_hash: string;
  root_hash: string;
  issued_at: string;
  key_id: string;
}

export interface MarketplaceCheckpointEnvelope {
  checkpoint: MarketplaceTransparencyCheckpoint;
  signature: string;
}

const HASH_RE = /^[a-f0-9]{64}$/;
const KEY_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(
  object: Record<string, unknown>,
  field: string,
  maxLength = 500
): string {
  const value = object[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    contractError("invalid_checkpoint", `${field} must be a non-empty string`);
  }
  if (value.trim().length > maxLength) {
    contractError("invalid_checkpoint", `${field} is too long`);
  }
  return value.trim();
}

function requiredHash(object: Record<string, unknown>, field: string): string {
  const value = requiredString(object, field, 64);
  if (!HASH_RE.test(value)) {
    contractError("invalid_checkpoint", `${field} must be a SHA-256 hex digest`);
  }
  return value;
}

export function parseMarketplaceTransparencyCheckpoint(
  input: unknown
): MarketplaceTransparencyCheckpoint {
  if (!isRecord(input)) {
    contractError("invalid_checkpoint", "checkpoint must be an object");
  }
  const allowed = new Set([
    "v",
    "kind",
    "marketplace",
    "tree_size",
    "last_entry_hash",
    "root_hash",
    "issued_at",
    "key_id",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      contractError("invalid_checkpoint", `checkpoint.${key} is unknown`);
    }
  }
  if (input.v !== 1) {
    contractError("invalid_checkpoint", "checkpoint.v must be 1");
  }
  if (input.kind !== MARKETPLACE_CHECKPOINT_KIND) {
    contractError("invalid_checkpoint", "checkpoint.kind is invalid");
  }
  const treeSize = input.tree_size;
  if (
    typeof treeSize !== "number" ||
    !Number.isInteger(treeSize) ||
    treeSize < 0
  ) {
    contractError(
      "invalid_checkpoint",
      "tree_size must be a non-negative integer"
    );
  }
  const marketplace = requiredString(input, "marketplace", 500);
  let parsed: URL;
  try {
    parsed = new URL(marketplace);
  } catch {
    contractError("invalid_checkpoint", "marketplace must be a URL");
  }
  if (parsed.origin !== marketplace) {
    contractError("invalid_checkpoint", "marketplace must be a bare origin");
  }
  const issuedAt = requiredString(input, "issued_at", 40);
  if (Number.isNaN(Date.parse(issuedAt))) {
    contractError("invalid_checkpoint", "issued_at must be an RFC 3339 date");
  }
  const keyId = requiredString(input, "key_id", 128);
  if (!KEY_ID_RE.test(keyId)) {
    contractError("invalid_checkpoint", "key_id is invalid");
  }
  return {
    v: 1,
    kind: MARKETPLACE_CHECKPOINT_KIND,
    marketplace,
    tree_size: treeSize,
    last_entry_hash: requiredHash(input, "last_entry_hash"),
    root_hash: requiredHash(input, "root_hash"),
    // Preserve the exact signed representation; normalizing here would make
    // signatures over non-millisecond timestamps fail verification.
    issued_at: issuedAt,
    key_id: keyId,
  };
}

export function canonicalMarketplaceCheckpoint(
  checkpoint: MarketplaceTransparencyCheckpoint
): string {
  return stableStringify(checkpoint);
}

export async function signMarketplaceCheckpoint(
  privateKeyBase64: string,
  checkpoint: MarketplaceTransparencyCheckpoint
): Promise<string> {
  const parsed = parseMarketplaceTransparencyCheckpoint(checkpoint);
  return await signReleasePayload(
    privateKeyBase64,
    canonicalMarketplaceCheckpoint(parsed)
  );
}

export async function verifyMarketplaceCheckpoint(
  publicKeyBase64: string,
  checkpoint: MarketplaceTransparencyCheckpoint,
  signatureBase64: string
): Promise<boolean> {
  try {
    const parsed = parseMarketplaceTransparencyCheckpoint(checkpoint);
    return await verifyReleaseSignature(
      publicKeyBase64,
      canonicalMarketplaceCheckpoint(parsed),
      signatureBase64
    );
  } catch {
    return false;
  }
}

export function parseMarketplaceCheckpointEnvelope(
  input: unknown
): MarketplaceCheckpointEnvelope {
  if (!isRecord(input)) {
    contractError("invalid_checkpoint", "checkpoint envelope must be an object");
  }
  if (!isRecord(input.checkpoint)) {
    contractError("invalid_checkpoint", "checkpoint must be an object");
  }
  const signature = input.signature;
  if (typeof signature !== "string" || signature.length === 0) {
    contractError("invalid_checkpoint", "signature must be a string");
  }
  return {
    checkpoint: parseMarketplaceTransparencyCheckpoint(input.checkpoint),
    signature,
  };
}
