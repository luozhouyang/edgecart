import type { Metadata, MetadataValue } from "@edgecart/contract";
import {
  parseSemver,
  signReleasePayload,
  stableStringify,
  verifyReleaseSignature,
} from "@edgecart/plugin-sdk";
import { contractError } from "./errors";

export const MARKETPLACE_ATTESTATION_VERSION = 1 as const;
export const MARKETPLACE_ATTESTATION_KIND =
  "edgecart.marketplace.release" as const;
export const MARKETPLACE_MAX_BUNDLE_BYTES = 10 * 1024 * 1024;

const HASH_RE = /^[a-f0-9]{64}$/;
const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/;
const NAMESPACE_RE = /^[a-z][a-z0-9]*$/;
const KEY_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

export type MarketplaceChannel = "stable" | "prerelease";
export type MarketplaceAttestationReview =
  | "auto_approved"
  | "manual_approved";

export type MarketplaceAttestationPublisher = {
  id: string;
  namespace: string;
  key_id: string;
  key_fingerprint: string;
};

export type MarketplaceAttestationPricing = {
  model: "free" | "paid";
  price_cents?: number;
  currency?: string;
};

export type MarketplaceReleaseAttestation = {
  v: 1;
  kind: "edgecart.marketplace.release";
  marketplace: string;
  key_id: string;
  listing_id: string;
  plugin_id: string;
  version: string;
  channel: MarketplaceChannel;
  manifest_hash: string;
  trust_hash: string;
  bundle_hash: string;
  bundle_size: number;
  publisher: MarketplaceAttestationPublisher;
  scan: {
    verdict: "pass" | "warn";
    ruleset: string;
    report_hash: string;
  };
  review: MarketplaceAttestationReview;
  published_at: string;
  pricing: MarketplaceAttestationPricing;
};

export type MarketplaceAttestationEnvelope = {
  kid: string;
  payload: MarketplaceReleaseAttestation;
  signature: string;
};

const ATTESTATION_KEYS = new Set([
  "v",
  "kind",
  "marketplace",
  "key_id",
  "listing_id",
  "plugin_id",
  "version",
  "channel",
  "manifest_hash",
  "trust_hash",
  "bundle_hash",
  "bundle_size",
  "publisher",
  "scan",
  "review",
  "published_at",
  "pricing",
]);

function isRecord(value: MetadataValue | undefined): value is Metadata {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(
  object: Metadata,
  field: string,
  maxLength = 200
): string {
  const value = object[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    contractError("invalid_attestation", `${field} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    contractError(
      "invalid_attestation",
      `${field} must be at most ${maxLength} characters`
    );
  }
  return trimmed;
}

function requiredHash(
  object: Metadata,
  field: string
): string {
  const value = requiredString(object, field, 64);
  if (!HASH_RE.test(value)) {
    contractError(
      "invalid_attestation",
      `${field} must be a lowercase SHA-256 hex digest`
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
    contractError("invalid_attestation", `${field} must be an RFC 3339 UTC date`);
  }
  return value;
}

function parseMarketplaceUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    contractError("invalid_attestation", "marketplace must be a URL");
  }
  const localhost =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(localhost && parsed.protocol === "http:")) {
    contractError(
      "invalid_attestation",
      "marketplace must use https (http is allowed for localhost only)"
    );
  }
  if (parsed.origin !== value.replace(/\/$/, "")) {
    contractError(
      "invalid_attestation",
      "marketplace must be a bare origin without path, query or fragment"
    );
  }
  return parsed.origin;
}

function parsePublisher(value: MetadataValue): MarketplaceAttestationPublisher {
  if (!isRecord(value)) {
    contractError("invalid_attestation", "publisher must be an object");
  }
  const publisherKeys = new Set(["id", "namespace", "key_id", "key_fingerprint"]);
  for (const key of Object.keys(value)) {
    if (!publisherKeys.has(key)) {
      contractError("invalid_attestation", `publisher.${key} is unknown`);
    }
  }
  const id = requiredString(value, "id", 128);
  const namespace = requiredString(value, "namespace", 64);
  if (!NAMESPACE_RE.test(namespace)) {
    contractError(
      "invalid_attestation",
      "publisher.namespace must look like a plugin id prefix"
    );
  }
  const keyId = requiredString(value, "key_id", 128);
  if (!KEY_ID_RE.test(keyId)) {
    contractError("invalid_attestation", "publisher.key_id is invalid");
  }
  return {
    id,
    namespace,
    key_id: keyId,
    key_fingerprint: requiredHash(value, "key_fingerprint"),
  };
}

function parseScan(value: MetadataValue): MarketplaceReleaseAttestation["scan"] {
  if (!isRecord(value)) {
    contractError("invalid_attestation", "scan must be an object");
  }
  for (const key of Object.keys(value)) {
    if (key !== "verdict" && key !== "ruleset" && key !== "report_hash") {
      contractError("invalid_attestation", `scan.${key} is unknown`);
    }
  }
  if (value.verdict !== "pass" && value.verdict !== "warn") {
    contractError("invalid_attestation", "scan.verdict must be pass or warn");
  }
  return {
    verdict: value.verdict,
    ruleset: requiredString(value, "ruleset", 128),
    report_hash: requiredHash(value, "report_hash"),
  };
}

function parsePricing(value: MetadataValue): MarketplaceAttestationPricing {
  if (!isRecord(value)) {
    contractError("invalid_attestation", "pricing must be an object");
  }
  const model = value.model;
  if (model !== "free" && model !== "paid") {
    contractError("invalid_attestation", "pricing.model is invalid");
  }
  if (model === "free") {
    return { model: "free" };
  }
  const price = value.price_cents;
  if (
    typeof price !== "number" ||
    !Number.isInteger(price) ||
    price < 0
  ) {
    contractError(
      "invalid_attestation",
      "pricing.price_cents must be a non-negative integer"
    );
  }
  const currency = value.currency;
  if (typeof currency !== "string" || !CURRENCY_RE.test(currency)) {
    contractError(
      "invalid_attestation",
      "pricing.currency must be a three-letter uppercase code"
    );
  }
  return { model: "paid", price_cents: price, currency };
}

export function parseMarketplaceReleaseAttestation(
  input: MetadataValue
): MarketplaceReleaseAttestation {
  if (!isRecord(input)) {
    contractError("invalid_attestation", "attestation must be an object");
  }
  for (const key of Object.keys(input)) {
    if (!ATTESTATION_KEYS.has(key)) {
      contractError("invalid_attestation", `attestation.${key} is unknown`);
    }
  }
  if (input.v !== MARKETPLACE_ATTESTATION_VERSION) {
    contractError("invalid_attestation", "attestation.v must be 1");
  }
  if (input.kind !== MARKETPLACE_ATTESTATION_KIND) {
    contractError(
      "invalid_attestation",
      `attestation.kind must be ${MARKETPLACE_ATTESTATION_KIND}`
    );
  }
  const marketplace = parseMarketplaceUrl(
    requiredString(input, "marketplace", 500)
  );
  const keyId = requiredString(input, "key_id", 128);
  if (!KEY_ID_RE.test(keyId)) {
    contractError("invalid_attestation", "key_id is invalid");
  }
  const listingId = requiredString(input, "listing_id", 128);
  const pluginId = requiredString(input, "plugin_id", 128);
  if (!PLUGIN_ID_RE.test(pluginId)) {
    contractError(
      "invalid_attestation",
      "plugin_id must look like publisher.slug"
    );
  }
  const version = requiredString(input, "version", 64);
  if (!parseSemver(version)) {
    contractError("invalid_attestation", "version must be SemVer");
  }
  const channel = input.channel;
  if (channel !== "stable" && channel !== "prerelease") {
    contractError("invalid_attestation", "channel must be stable or prerelease");
  }
  const bundleSize = input.bundle_size;
  if (
    typeof bundleSize !== "number" ||
    !Number.isInteger(bundleSize) ||
    bundleSize < 1 ||
    bundleSize > MARKETPLACE_MAX_BUNDLE_BYTES
  ) {
    contractError(
      "invalid_attestation",
      `bundle_size must be an integer between 1 and ${MARKETPLACE_MAX_BUNDLE_BYTES}`
    );
  }
  const publisher = parsePublisher(input.publisher);
  if (!pluginId.startsWith(`${publisher.namespace}.`)) {
    contractError(
      "invalid_attestation",
      "plugin_id must start with publisher.namespace"
    );
  }
  const review = input.review;
  if (review !== "auto_approved" && review !== "manual_approved") {
    contractError(
      "invalid_attestation",
      "review must be auto_approved or manual_approved"
    );
  }
  return {
    v: MARKETPLACE_ATTESTATION_VERSION,
    kind: MARKETPLACE_ATTESTATION_KIND,
    marketplace,
    key_id: keyId,
    listing_id: listingId,
    plugin_id: pluginId,
    version,
    channel,
    manifest_hash: requiredHash(input, "manifest_hash"),
    trust_hash: requiredHash(input, "trust_hash"),
    bundle_hash: requiredHash(input, "bundle_hash"),
    bundle_size: bundleSize,
    publisher,
    scan: parseScan(input.scan),
    review,
    published_at: requiredIsoDate(input, "published_at"),
    pricing: parsePricing(input.pricing),
  };
}

/** Canonical bytes the marketplace signs. */
export function canonicalMarketplaceReleaseAttestation(
  attestation: MarketplaceReleaseAttestation
): string {
  return stableStringify(attestation);
}

export async function signMarketplaceReleaseAttestation(
  privateKeyBase64: string,
  attestation: MarketplaceReleaseAttestation
): Promise<string> {
  const parsed = parseMarketplaceReleaseAttestation(attestation);
  return await signReleasePayload(
    privateKeyBase64,
    canonicalMarketplaceReleaseAttestation(parsed)
  );
}

export async function verifyMarketplaceReleaseAttestation(
  publicKeyBase64: string,
  attestation: MarketplaceReleaseAttestation,
  signatureBase64: string
): Promise<boolean> {
  try {
    const parsed = parseMarketplaceReleaseAttestation(attestation);
    return await verifyReleaseSignature(
      publicKeyBase64,
      canonicalMarketplaceReleaseAttestation(parsed),
      signatureBase64
    );
  } catch {
    return false;
  }
}

export function parseMarketplaceAttestationEnvelope(
  input: MetadataValue | undefined
): MarketplaceAttestationEnvelope {
  if (!isRecord(input)) {
    contractError(
      "invalid_attestation",
      "attestation envelope must be an object"
    );
  }
  for (const key of Object.keys(input)) {
    if (key !== "kid" && key !== "payload" && key !== "signature") {
      contractError("invalid_attestation", `attestation.${key} is unknown`);
    }
  }
  const kid = requiredString(input, "kid", 128);
  if (!KEY_ID_RE.test(kid)) {
    contractError("invalid_attestation", "attestation.kid is invalid");
  }
  const payload = parseMarketplaceReleaseAttestation(input.payload);
  if (payload.key_id !== kid) {
    contractError(
      "invalid_attestation",
      "attestation.kid must match payload.key_id"
    );
  }
  const signature = requiredString(input, "signature", 8192);
  return { kid, payload, signature };
}

export async function verifyMarketplaceAttestationEnvelope(
  publicKeyBase64: string,
  input: MetadataValue | undefined
): Promise<MarketplaceReleaseAttestation | null> {
  try {
    const envelope = parseMarketplaceAttestationEnvelope(input);
    const valid = await verifyMarketplaceReleaseAttestation(
      publicKeyBase64,
      envelope.payload,
      envelope.signature
    );
    return valid ? envelope.payload : null;
  } catch {
    return null;
  }
}
