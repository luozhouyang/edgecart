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
  sha256Hex,
  decodeBase64,
  encodeBase64,
  parseSemver,
  compareSemver,
  isValidSemverRange,
  satisfiesSemverRange,
  satisfiesRange,
  isEdgecartCompatible,
  assertEdgecartCompatible,
} from "@edgecart/plugin-sdk";

export type {
  PluginManifest,
  PluginCapability,
  PluginHook,
  PluginPublisher,
  ParsedSemver,
} from "@edgecart/plugin-sdk";
