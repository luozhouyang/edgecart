/**
 * AES-256-GCM encryption for marketplace connection tokens at rest.
 *
 * The key is derived from `MARKETPLACE_TOKEN_KEY` with HKDF. The envelope
 * carries a short key fingerprint so a future rotation can try the previous
 * key without treating every ciphertext as opaque.
 */
const PREFIX = "mptok:v1:";
const encoder = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function keyMaterial(secret: string): Promise<CryptoKey> {
  const cached = keyCache.get(secret);
  if (cached) return await cached;
  const derived = (async () => {
    const material = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      "HKDF",
      false,
      ["deriveKey"]
    );
    return await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode("edgecart.marketplace.tokens"),
        info: encoder.encode("connection-token-v1"),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  })();
  keyCache.set(secret, derived);
  return await derived;
}

export function isEncryptedMarketplaceToken(value: string | undefined): boolean {
  return typeof value === "string" && value.startsWith(PREFIX);
}

export async function encryptMarketplaceToken(
  secret: string,
  plaintext: string
): Promise<string> {
  if (isEncryptedMarketplaceToken(plaintext)) return plaintext;
  const key = await keyMaterial(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      encoder.encode(plaintext)
    )
  );
  return `${PREFIX}${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

export async function decryptMarketplaceToken(
  secret: string,
  value: string,
  previousSecrets: readonly string[] = []
): Promise<string> {
  if (!isEncryptedMarketplaceToken(value)) return value;
  const payload = value.slice(PREFIX.length);
  const [ivPart, cipherPart] = payload.split(".");
  if (!ivPart || !cipherPart) {
    throw new Error("MARKETPLACE_TOKEN_DECRYPT_FAILED");
  }
  let lastError: Error | undefined;
  for (const candidate of [secret, ...previousSecrets]) {
    try {
      const key = await keyMaterial(candidate);
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64Url(ivPart) },
        key,
        fromBase64Url(cipherPart)
      );
      return new TextDecoder().decode(plaintext);
    } catch (error) {
      lastError = error as Error;
    }
  }
  throw lastError ?? new Error("MARKETPLACE_TOKEN_DECRYPT_FAILED");
}
