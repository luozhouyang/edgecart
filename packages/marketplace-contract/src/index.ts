/**
 * `@edgecart/marketplace-contract`
 *
 * Shared wire and cryptographic contract between the EdgeCart marketplace
 * service and EdgeCart instances. The package intentionally has no runtime
 * dependency beyond `@edgecart/plugin-sdk`; when it is published to npm the
 * build inlines the SDK so consumers depend on one versioned artifact.
 */
export * from "./errors";
export * from "./attestation";
export * from "./revocations";
export * from "./transparency";
export * from "./api";

export {
  PLUGIN_API_VERSION,
  PLUGIN_MANIFEST_SCHEMA_VERSION,
  PLUGIN_CAPABILITIES,
  PLUGIN_HOOK_DEFINITIONS,
  PluginManifestError,
  parsePluginManifest,
  computePluginTrustHash,
  computePluginManifestHash,
  stableStringify,
  releaseSignaturePayload,
  verifyReleaseSignature,
  signReleasePayload,
  publisherKeyFingerprint,
  validatePublisherPublicKey,
  generateReleaseSigningKeyPair,
  sha256Hex as sha256Bytes,
  decodeBase64,
  encodeBase64,
  parseSemver,
  isValidSemverRange,
  satisfiesSemverRange,
  satisfiesRange,
  isEdgecartCompatible,
  assertEdgecartCompatible,
} from "@edgecart/plugin-sdk";

import {
  compareSemver as compareParsedSemver,
  parseSemver as parseSemverValue,
  sha256Hex as sha256Bytes,
  type ParsedSemver,
} from "@edgecart/plugin-sdk";

const textEncoder = new TextEncoder();

/** Accepts the same string or byte inputs as the marketplace contract. */
export async function sha256Hex(
  input: ArrayBuffer | Uint8Array | string
): Promise<string> {
  return await sha256Bytes(
    typeof input === "string" ? textEncoder.encode(input) : input
  );
}

/** Compare two SemVer strings (or already-parsed versions). */
export function compareSemver(
  left: string | ParsedSemver,
  right: string | ParsedSemver
): number {
  const parsedLeft =
    typeof left === "string" ? parseSemverValue(left) : left;
  const parsedRight =
    typeof right === "string" ? parseSemverValue(right) : right;
  if (!parsedLeft || !parsedRight) {
    throw new TypeError("compareSemver requires valid SemVer versions");
  }
  return compareParsedSemver(parsedLeft, parsedRight);
}

export type {
  PluginManifest,
  PluginCapability,
  PluginHook,
  PluginPublisher,
  ParsedSemver,
} from "@edgecart/plugin-sdk";
