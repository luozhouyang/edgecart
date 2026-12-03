/**
 * Bindings the asset Worker reads. This is the generated `Env` narrowed to the
 * bindings actually used, so the handlers and their unit tests cannot depend
 * on host-app bindings by accident.
 */
export interface PluginAssetsEnv {
  ASSETS: R2Bucket;
  STOREFRONT_ORIGINS?: string;
}

/** Strict plugin id: publisher.slug (the same shape the registry accepts). */
const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/;

const CONTENT_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  woff2: "font/woff2",
  map: "application/json; charset=utf-8",
};

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
const REVALIDATE_CACHE = "public, max-age=0, must-revalidate";

export interface PluginAssetRef {
  pluginId: string;
  assetPath: string;
  contentType: string;
}

/**
 * Parses `/plugins/<pluginId>/<asset path>` and rejects anything that could
 * escape the plugin prefix or name a file type the Worker does not serve.
 * Returns null for every unacceptable request so the caller can answer 404
 * without revealing why.
 */
export function parsePluginAssetPath(
  pathname: string
): PluginAssetRef | null {
  const match = pathname.match(/^\/plugins\/([^/]+)\/(.+)$/);
  if (!match) return null;

  const pluginId = match[1];
  if (!PLUGIN_ID_PATTERN.test(pluginId)) return null;

  const segments: string[] = [];
  for (const raw of match[2].split("/")) {
    if (!raw) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      decoded.length === 0 ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return null;
    }
    segments.push(decoded);
  }

  const last = segments[segments.length - 1];
  const extension = last.includes(".")
    ? last.slice(last.lastIndexOf(".") + 1).toLowerCase()
    : "";
  const contentType = CONTENT_TYPES[extension];
  if (!contentType) return null;

  return {
    pluginId,
    assetPath: segments.join("/"),
    contentType,
  };
}

function originFrom(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === "'self'") return trimmed;
  if (trimmed.includes("*")) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    // Only a bare origin is allowed; paths could smuggle directives.
    if (url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Builds the `frame-ancestors` source list; never a wildcard. */
export function frameAncestors(value: string | undefined): string {
  const origins = (value ?? "")
    .split(",")
    .map(originFrom)
    .filter((origin): origin is string => origin !== null);
  return origins.length > 0 ? origins.join(" ") : "'self'";
}

function htmlCsp(storefrontOrigins: string | undefined): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data:",
    "connect-src 'self' https:",
    `frame-ancestors ${frameAncestors(storefrontOrigins)}`,
  ].join("; ");
}

function securityHeaders(
  ref: PluginAssetRef,
  env: PluginAssetsEnv,
  versioned: boolean
): Headers {
  const headers = new Headers();
  headers.set("Content-Type", ref.contentType);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  // Only a versioned URL may be cached forever. Unversioned assets still get
  // a short cache but must revalidate, so replacing an R2 object cannot pin a
  // stale bundle in browsers.
  headers.set(
    "Cache-Control",
    versioned ? IMMUTABLE_CACHE : REVALIDATE_CACHE
  );
  if (ref.contentType.startsWith("text/html")) {
    headers.set("Content-Security-Policy", htmlCsp(env.STOREFRONT_ORIGINS));
  }
  return headers;
}

function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

function methodNotAllowed(): Response {
  return new Response("Method not allowed", {
    status: 405,
    headers: {
      Allow: "GET, HEAD",
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * A URL is immutable only when `?v=` matches the object's current ETag. The
 * query value alone cannot pin a stale R2 object under a year-long cache; an
 * arbitrary or mistyped version falls back to ETag revalidation.
 */
function isVersionedRequest(url: URL, etag: string | undefined): boolean {
  if (!etag) return false;
  const tag = etag.replace(/^W\//, "").replace(/^"|"$/g, "");
  return url.searchParams.get("v") === tag;
}

/**
 * Serves immutable plugin assets from R2 under a dedicated origin, isolated
 * from the storefront and admin app.
 */
export async function handlePluginAssetRequest(
  request: Request,
  env: PluginAssetsEnv
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed();
  }

  const url = new URL(request.url);
  const ref = parsePluginAssetPath(url.pathname);
  if (!ref) return notFound();

  const key = `plugins/${ref.pluginId}/${ref.assetPath}`;
  const ifNoneMatch = request.headers.get("if-none-match");

  if (request.method === "HEAD") {
    const object = await env.ASSETS.head(key);
    if (!object) return notFound();
    const headers = securityHeaders(
      ref,
      env,
      isVersionedRequest(url, object.httpEtag)
    );
    headers.set("Content-Length", String(object.size));
    if (object.httpEtag) headers.set("ETag", object.httpEtag);
    if (object.httpEtag && ifNoneMatch === object.httpEtag) {
      headers.delete("Content-Length");
      return new Response(null, { status: 304, headers });
    }
    return new Response(null, { status: 200, headers });
  }

  const object = await env.ASSETS.get(key);
  if (!object) return notFound();
  const headers = securityHeaders(
    ref,
    env,
    isVersionedRequest(url, object.httpEtag)
  );
  headers.set("Content-Length", String(object.size));
  if (object.httpEtag) headers.set("ETag", object.httpEtag);
  if (object.httpEtag && ifNoneMatch === object.httpEtag) {
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { status: 200, headers });
}

export default {
  async fetch(
    request: Request,
    env: PluginAssetsEnv
  ): Promise<Response> {
    return await handlePluginAssetRequest(request, env);
  },
};
