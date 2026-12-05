const encoder = new TextEncoder();
const decoder = new TextDecoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

export interface StorefrontReadClaims {
  v: 1;
  kind: "storefront-read";
  storeId: string;
  salesChannelIds: string[];
  regionId: string | null;
  currencyCode: string;
  locale: string | null;
  storeName: string;
  storeDescription: string | null;
  exp: number;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export class StorefrontReadTokenError extends Error {
  constructor(
    readonly code: "TOKEN_INVALID" | "TOKEN_EXPIRED",
    message: string
  ) {
    super(message);
    this.name = "StorefrontReadTokenError";
  }
}

function hmacKey(secret: string): Promise<CryptoKey> {
  let cached = keyCache.get(secret);
  if (!cached) {
    cached = crypto.subtle.importKey(
      "raw",
      encoder.encode(`storefront-read:${secret}`),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"]
    );
    keyCache.set(secret, cached);
  }
  return cached;
}

async function sign(secret: string, payload: string): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    encoder.encode(payload)
  );
  return toBase64Url(new Uint8Array(signature));
}

function safeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export async function createStorefrontReadToken(
  secret: string,
  claims: StorefrontReadClaims
): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(claims)));
  return `${payload}.${await sign(secret, payload)}`;
}

function isClaims(value: unknown): value is StorefrontReadClaims {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const claims = value as Record<string, unknown>;
  return (
    claims.v === 1 &&
    claims.kind === "storefront-read" &&
    typeof claims.storeId === "string" &&
    Array.isArray(claims.salesChannelIds) &&
    claims.salesChannelIds.every((id) => typeof id === "string") &&
    (claims.regionId === null || typeof claims.regionId === "string") &&
    typeof claims.currencyCode === "string" &&
    (claims.locale === null || typeof claims.locale === "string") &&
    typeof claims.storeName === "string" &&
    (claims.storeDescription === null ||
      typeof claims.storeDescription === "string") &&
    typeof claims.exp === "number" &&
    Number.isFinite(claims.exp)
  );
}

export async function verifyStorefrontReadToken(
  secret: string,
  token: string
): Promise<StorefrontReadClaims> {
  const parts = token.split(".");
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
    throw new StorefrontReadTokenError("TOKEN_INVALID", "invalid read token");
  }
  const [payload, signature] = parts;
  const expected = await sign(secret, payload);
  if (!safeEqual(signature, expected)) {
    throw new StorefrontReadTokenError("TOKEN_INVALID", "invalid signature");
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(decoder.decode(fromBase64Url(payload)));
  } catch {
    throw new StorefrontReadTokenError("TOKEN_INVALID", "invalid payload");
  }
  if (!isClaims(decoded)) {
    throw new StorefrontReadTokenError("TOKEN_INVALID", "invalid claims");
  }
  if (decoded.exp <= Date.now()) {
    throw new StorefrontReadTokenError("TOKEN_EXPIRED", "read token expired");
  }
  return decoded;
}
