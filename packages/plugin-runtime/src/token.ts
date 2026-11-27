const encoder = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

export interface InvocationSubject {
  customerId?: string;
  cartId?: string;
  orderId?: string;
}

export interface InvocationClaims {
  v: 1;
  installId: string;
  storeId: string;
  pluginId: string;
  capabilities: string[];
  requestId: string;
  subject?: InvocationSubject;
  exp: number;
}

export class PluginTokenError extends Error {
  constructor(
    readonly code: "TOKEN_INVALID" | "TOKEN_EXPIRED",
    message: string
  ) {
    super(message);
    this.name = "PluginTokenError";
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

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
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

export async function signInvocationToken(
  secret: string,
  claims: InvocationClaims
): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(claims)));
  return `${payload}.${await sign(secret, payload)}`;
}

export async function verifyInvocationToken(
  secret: string,
  token: string
): Promise<InvocationClaims> {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) {
    throw new PluginTokenError("TOKEN_INVALID", "Malformed invocation token");
  }
  const expected = await sign(secret, payload);
  if (!safeEqual(signature, expected)) {
    throw new PluginTokenError("TOKEN_INVALID", "Invalid token signature");
  }

  let claims: InvocationClaims;
  try {
    claims = JSON.parse(
      new TextDecoder().decode(fromBase64Url(payload))
    ) as InvocationClaims;
  } catch {
    throw new PluginTokenError("TOKEN_INVALID", "Invalid token payload");
  }

  if (
    claims.v !== 1 ||
    typeof claims.installId !== "string" ||
    typeof claims.storeId !== "string" ||
    typeof claims.pluginId !== "string" ||
    !Array.isArray(claims.capabilities) ||
    typeof claims.requestId !== "string" ||
    typeof claims.exp !== "number"
  ) {
    throw new PluginTokenError("TOKEN_INVALID", "Invalid token claims");
  }
  if (claims.exp <= Date.now()) {
    throw new PluginTokenError("TOKEN_EXPIRED", "Invocation token expired");
  }
  return claims;
}

export function tokenTtlMs(kind: "sync" | "action" | "long"): number {
  switch (kind) {
    case "action":
      return 5 * 60_000;
    case "long":
      return 15 * 60_000;
    default:
      return 30_000;
  }
}
