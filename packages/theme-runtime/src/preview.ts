import { fromBase64Url, toBase64Url } from "@edgecart/infra";
import type { ThemePreviewClaims } from "./types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

export type ThemePreviewErrorCode =
  | "TOKEN_INVALID"
  | "TOKEN_EXPIRED";

export class ThemePreviewError extends Error {
  constructor(
    readonly code: ThemePreviewErrorCode,
    message: string
  ) {
    super(message);
    this.name = "ThemePreviewError";
  }
}

function hmacKey(secret: string): Promise<CryptoKey> {
  let cached = keyCache.get(secret);
  if (!cached) {
    cached = crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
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

export async function createThemePreviewToken(
  secret: string,
  claims: ThemePreviewClaims
): Promise<string> {
  const payload = toBase64Url(
    encoder.encode(JSON.stringify(claims))
  );
  return `${payload}.${await sign(secret, payload)}`;
}

function isClaims(value: unknown): value is ThemePreviewClaims {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const claims = value as Record<string, unknown>;
  return (
    claims.v === 1 &&
    typeof claims.storeId === "string" &&
    typeof claims.installationId === "string" &&
    typeof claims.releaseId === "string" &&
    typeof claims.exp === "number" &&
    Number.isFinite(claims.exp) &&
    (claims.draft === undefined || typeof claims.draft === "boolean")
  );
}

export async function verifyThemePreviewToken(
  secret: string,
  token: string
): Promise<ThemePreviewClaims> {
  const parts = token.split(".");
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
    throw new ThemePreviewError(
      "TOKEN_INVALID",
      "invalid preview token"
    );
  }
  const [payload, signature] = parts;
  const expected = await sign(secret, payload);
  if (!safeEqual(signature, expected)) {
    throw new ThemePreviewError(
      "TOKEN_INVALID",
      "invalid preview token signature"
    );
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(decoder.decode(fromBase64Url(payload)));
  } catch {
    throw new ThemePreviewError(
      "TOKEN_INVALID",
      "invalid preview token payload"
    );
  }

  if (!isClaims(decoded)) {
    throw new ThemePreviewError(
      "TOKEN_INVALID",
      "invalid preview token claims"
    );
  }
  if (decoded.exp <= Date.now()) {
    throw new ThemePreviewError(
      "TOKEN_EXPIRED",
      "Preview token expired"
    );
  }
  return decoded;
}
