export {
  decodeBase64,
  encodeBase64,
  verifyReleaseSignature,
  signReleasePayload,
  validatePublisherPublicKey,
  publisherKeyFingerprint,
  generateReleaseSigningKeyPair,
  sha256Hex,
  RELEASE_SIGNATURE_ALGORITHM as PLUGIN_SIGNATURE_ALGORITHM,
} from "@edgecart/infra";
import { releaseSignaturePayload as payload } from "@edgecart/infra";

export function releaseSignaturePayload(
  pluginId: string,
  version: string,
  trustHash: string,
  bundleHash: string
): string {
  return payload(pluginId, version, trustHash, bundleHash);
}
