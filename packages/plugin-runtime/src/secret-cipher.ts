import {
  isSecretLikeSettingName,
  type SettingField,
} from "@edgecart/plugin-blocks";
import type { PluginSettings } from "@edgecart/commerce-core";

/**
 * Secret settings are encrypted at rest with AES-256-GCM. The envelope names
 * the key that produced it (`enc:v2:<key-id>:...`) so a rotation can identify
 * ciphertext written by the previous key instead of failing the whole row.
 * `enc:v1:` values predate key ids and are decrypted with the configured key
 * ring, then re-encrypted on the next write.
 */
const V1_PREFIX = "enc:v1:";
const V2_PREFIX = "enc:v2:";
const encoder = new TextEncoder();
const keyCache = new Map<string, Promise<KeyMaterial>>();

interface KeyMaterial {
  key: CryptoKey;
  id: string;
}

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

async function keyMaterial(secret: string): Promise<KeyMaterial> {
  const cached = keyCache.get(secret);
  if (cached) return await cached;
  const derived = (async () => {
    const keyDigest = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(secret)
    );
    // A short, non-secret fingerprint. It identifies the key ring entry; the
    // key itself is still derived with HKDF below.
    const id = toBase64Url(new Uint8Array(keyDigest).slice(0, 12));
    const material = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      "HKDF",
      false,
      ["deriveKey"]
    );
    const key = await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode("edgecart.plugin.settings"),
        info: encoder.encode("secret-v1"),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
    return { key, id };
  })();
  keyCache.set(secret, derived);
  return await derived;
}

export function isEncryptedSecret(value: string | undefined): boolean {
  return (
    typeof value === "string" &&
    (value.startsWith(V1_PREFIX) || value.startsWith(V2_PREFIX))
  );
}

/** Returns the key id of a v2 envelope, or null for legacy v1 values. */
function envelopeKeyId(value: string): string | null {
  if (!value.startsWith(V2_PREFIX)) return null;
  const payload = value.slice(V2_PREFIX.length);
  const separator = payload.indexOf(":");
  if (separator <= 0) return null;
  return payload.slice(0, separator);
}

function envelopePayload(value: string): string {
  if (value.startsWith(V2_PREFIX)) {
    const payload = value.slice(V2_PREFIX.length);
    const separator = payload.indexOf(":");
    if (separator <= 0) throw new Error("SETTINGS_DECRYPT_FAILED");
    return payload.slice(separator + 1);
  }
  if (value.startsWith(V1_PREFIX)) return value.slice(V1_PREFIX.length);
  throw new Error("SETTINGS_DECRYPT_FAILED");
}

async function decryptWith(key: CryptoKey, value: string): Promise<string> {
  const payload = envelopePayload(value);
  const [ivPart, cipherPart] = payload.split(".");
  if (!ivPart || !cipherPart) {
    throw new Error("SETTINGS_DECRYPT_FAILED");
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(ivPart) },
    key,
    fromBase64Url(cipherPart)
  );
  return new TextDecoder().decode(plaintext);
}

/**
 * Encrypts a secret setting at rest. Already-encrypted values are returned
 * unchanged; use {@link reencryptSecret} to migrate a value written by a
 * different key.
 */
export async function encryptSecret(
  secret: string,
  plaintext: string
): Promise<string> {
  if (isEncryptedSecret(plaintext)) return plaintext;
  const { key, id } = await keyMaterial(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      encoder.encode(plaintext)
    )
  );
  return `${V2_PREFIX}${id}:${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

/**
 * Decrypts a stored value. `previousSecrets` is the rotation ring: when the
 * current key does not match the envelope's key id, older keys are tried.
 * Plaintext legacy values are returned as-is.
 */
export async function decryptSecret(
  secret: string,
  value: string,
  previousSecrets: readonly string[] = []
): Promise<string> {
  if (!isEncryptedSecret(value)) return value;
  const expectedId = envelopeKeyId(value);
  let lastError: Error | undefined;
  for (const candidate of [secret, ...previousSecrets]) {
    const material = await keyMaterial(candidate);
    if (expectedId !== null && material.id !== expectedId) continue;
    try {
      return await decryptWith(material.key, value);
    } catch (error) {
      lastError = error as Error;
    }
  }
  throw lastError ?? new Error("SETTINGS_DECRYPT_FAILED");
}

/**
 * Migrates one value to the current key. Legacy v1 envelopes and envelopes
 * from a previous key are decrypted with the ring and re-encrypted.
 */
export async function reencryptSecret(
  secret: string,
  value: string,
  previousSecrets: readonly string[] = []
): Promise<string> {
  if (!isEncryptedSecret(value)) return await encryptSecret(secret, value);
  const expectedId = envelopeKeyId(value);
  const current = await keyMaterial(secret);
  if (expectedId !== null && expectedId === current.id) return value;
  const plaintext = await decryptSecret(secret, value, previousSecrets);
  return await encryptSecret(secret, plaintext);
}

function secretSettingNames(
  schema: SettingField[],
  settings: PluginSettings
): string[] {
  if (schema.length > 0) {
    return schema
      .filter((field) => field.type === "secret")
      .map((field) => field.name);
  }
  // Schema-less legacy settings have no declared types. Use the same
  // conservative name heuristic the redaction layer applies, so a value that
  // is already withheld from plugins is also encrypted at rest.
  return Object.keys(settings).filter(isSecretLikeSettingName);
}

/** Encrypts every declared secret value before it is written to D1. */
export async function encryptSettingsSecrets(
  schema: SettingField[],
  settings: PluginSettings,
  secret: string | undefined
): Promise<PluginSettings> {
  if (!secret) return settings;
  const next = { ...settings };
  for (const name of secretSettingNames(schema, next)) {
    const value = next[name];
    if (typeof value === "string" && value.length > 0) {
      next[name] = await encryptSecret(secret, value);
    }
  }
  return next;
}

/**
 * Re-encrypts declared secrets under the current key. Used on settings writes
 * and lazy migration reads so a rotation with `PLUGIN_ENCRYPTION_KEY_PREVIOUS`
 * repairs stored values over time.
 */
export async function reencryptSettingsSecrets(
  schema: SettingField[],
  settings: PluginSettings,
  secret: string | undefined,
  previousSecrets: readonly string[] = []
): Promise<PluginSettings> {
  if (!secret) return settings;
  const next = { ...settings };
  for (const name of secretSettingNames(schema, next)) {
    const value = next[name];
    if (typeof value === "string" && value.length > 0) {
      next[name] = await reencryptSecret(
        secret,
        value,
        previousSecrets
      );
    }
  }
  return next;
}
