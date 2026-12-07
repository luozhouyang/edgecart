import {
  computePluginManifestHash,
  computePluginTrustHash,
  generateReleaseSigningKeyPair,
  parsePluginManifest,
  publisherKeyFingerprint,
  releaseSignaturePayload,
  sha256Hex,
  signReleasePayload,
} from "../../packages/plugin-sdk/src/index.ts";
import {
  signMarketplaceReleaseAttestation,
  type MarketplaceAttestationEnvelope,
  type MarketplaceReleaseAttestation,
  type MarketplaceReleaseMetadata,
} from "../../packages/marketplace-contract/src/index.ts";

export interface MarketplaceReleaseFixtureInput {
  origin: string;
  kid: string;
  version: string;
  pluginId?: string;
  listingId?: string;
  remoteReleaseId?: string;
  capabilities?: string[];
  hooks?: string[];
  bundle?: Uint8Array;
}

export interface MarketplaceReleaseFixture {
  metadata: MarketplaceReleaseMetadata;
  payload: MarketplaceReleaseAttestation;
  envelope: MarketplaceAttestationEnvelope;
  bundle: Uint8Array;
  marketplaceKeys: Awaited<ReturnType<typeof generateReleaseSigningKeyPair>>;
  publisherKeys: Awaited<ReturnType<typeof generateReleaseSigningKeyPair>>;
}

export async function buildMarketplaceRelease(
  input: MarketplaceReleaseFixtureInput
): Promise<MarketplaceReleaseFixture> {
  const pluginId = input.pluginId ?? "acme.marketplace";
  const listingId = input.listingId ?? "mplst_1";
  const remoteReleaseId = input.remoteReleaseId ?? "mrel_1";
  const publisherKeys = await generateReleaseSigningKeyPair();
  const marketplaceKeys = await generateReleaseSigningKeyPair();
  const manifest = parsePluginManifest({
    schemaVersion: 1,
    id: pluginId,
    name: "Marketplace plugin",
    version: input.version,
    publisher: { id: "acme", name: "Acme" },
    engines: { edgecart: ">=0.1.0 <1.0.0" },
    runtime: "sandboxed",
    capabilities: input.capabilities ?? ["discounts:propose"],
    hooks: input.hooks ?? ["cart:calculate"],
  });
  const bundle =
    input.bundle ??
    new TextEncoder().encode(
      `export default { fetch() { return new Response("${input.version}") } }`
    );
  const bundleHash = await sha256Hex(bundle);
  const trustHash = await computePluginTrustHash(manifest);
  const manifestHash = await computePluginManifestHash(manifest);
  const keyFingerprint = await publisherKeyFingerprint(
    publisherKeys.publicKey
  );
  const payload: MarketplaceReleaseAttestation = {
    v: 1,
    kind: "edgecart.marketplace.release",
    marketplace: input.origin,
    key_id: input.kid,
    listing_id: listingId,
    plugin_id: pluginId,
    version: input.version,
    channel: "stable",
    manifest_hash: manifestHash,
    trust_hash: trustHash,
    bundle_hash: bundleHash,
    bundle_size: bundle.byteLength,
    publisher: {
      id: "mppub_1",
      namespace: "acme",
      key_id: "pk_1",
      key_fingerprint: keyFingerprint,
    },
    scan: {
      verdict: "pass",
      ruleset: "2026-12-01.1",
      report_hash: "a".repeat(64),
    },
    review: "auto_approved",
    published_at: "2026-12-03T10:00:00.000Z",
    pricing: { model: "free" },
  };
  const attestationSignature = await signMarketplaceReleaseAttestation(
    marketplaceKeys.privateKey,
    payload
  );
  const publisherSignature = await signReleasePayload(
    publisherKeys.privateKey,
    releaseSignaturePayload(pluginId, input.version, trustHash, bundleHash)
  );
  const envelope: MarketplaceAttestationEnvelope = {
    kid: input.kid,
    payload,
    signature: attestationSignature,
  };
  const metadata: MarketplaceReleaseMetadata = {
    remote_release_id: remoteReleaseId,
    listing_id: listingId,
    plugin_id: pluginId,
    version: input.version,
    channel: "stable",
    status: "published",
    manifest,
    manifest_hash: manifestHash,
    trust_hash: trustHash,
    bundle_hash: bundleHash,
    bundle_size: bundle.byteLength,
    publisher: {
      id: "mppub_1",
      namespace: "acme",
      name: "Acme",
      key_id: "pk_1",
      key_fingerprint: keyFingerprint,
      public_key: publisherKeys.publicKey,
    },
    publisher_signature: publisherSignature,
    attestation: envelope,
    published_at: payload.published_at,
  };
  return {
    metadata,
    payload,
    envelope,
    bundle,
    marketplaceKeys,
    publisherKeys,
  };
}
