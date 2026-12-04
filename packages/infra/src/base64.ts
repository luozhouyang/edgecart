const BASE64_BODY = /^[A-Za-z0-9+/]+$/;

/** Decodes standard or URL-safe base64; throws on malformed input. */
export function decodeBase64(value: string): Uint8Array {
  if (typeof value !== "string") {
    throw new Error("base64 value must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error("base64 value is empty");
  }
  const normalized = trimmed.replaceAll("-", "+").replaceAll("_", "/");
  const withoutPadding = normalized.replace(/=+$/, "");
  if (
    withoutPadding.length === 0 ||
    withoutPadding.length % 4 === 1 ||
    !BASE64_BODY.test(withoutPadding)
  ) {
    throw new Error("base64 value is malformed");
  }
  const padded =
    withoutPadding + "=".repeat((4 - (withoutPadding.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** Encodes bytes as standard base64 (with padding). */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

/** Encodes bytes as URL-safe base64 without padding. */
export function toBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** Decodes URL-safe or standard base64 without requiring padding. */
export function fromBase64Url(value: string): Uint8Array {
  return decodeBase64(value);
}
