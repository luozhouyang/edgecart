import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  THEME_PREVIEW_COOKIE,
  THEME_PREVIEW_COOKIE_MAX_AGE,
  THEME_PREVIEW_TOKEN_MAX_LENGTH,
} from "@/lib/theme/preview-cookie";
import { STOREFRONT_LOCALE_COOKIE } from "@/lib/storefront/locale";
import type { StorefrontBootstrap } from "@/lib/storefront/bootstrap-types";

type SerializableJsonValue =
  | null
  | boolean
  | number
  | string
  | SerializableJsonValue[]
  | { [key: string]: SerializableJsonValue };

type Serializable<T> = unknown extends T
  ? SerializableJsonValue
  : T extends (...args: never[]) => unknown
    ? never
    : T extends readonly (infer Item)[]
      ? Serializable<Item>[]
      : T extends object
        ? { [Key in keyof T]: Serializable<T[Key]> }
        : T;

const inputSchema = z.object({
  previewToken: z.string().max(THEME_PREVIEW_TOKEN_MAX_LENGTH).optional(),
});

type StartServerModule = typeof import("@tanstack/react-start/server");

export interface StorefrontBootstrapResponseDeps {
  loadStorefrontBootstrap: (input: {
    previewToken?: string;
    previewTokenSource: "url" | "cookie" | "none";
    locale: string | null;
    host: string | null;
  }) => Promise<{
    bootstrap: StorefrontBootstrap;
    previewCookie: "set" | "clear" | null;
  }>;
  server: Pick<
    StartServerModule,
    | "getCookie"
    | "setCookie"
    | "deleteCookie"
    | "getRequestHost"
    | "setResponseHeader"
  >;
  isProduction: boolean;
}

/**
 * Assembles the bootstrap server-function response: cache policy, preview
 * cookie transport, and locale, around the server-only loader.
 */
export async function buildStorefrontBootstrapResponse(
  data: z.infer<typeof inputSchema>,
  deps: StorefrontBootstrapResponseDeps
): Promise<Serializable<StorefrontBootstrap>> {
  deps.server.setResponseHeader("Cache-Control", "no-store");

  const urlToken = data.previewToken?.trim() || undefined;
  const cookieToken =
    deps.server.getCookie(THEME_PREVIEW_COOKIE)?.trim() || undefined;
  const previewToken = urlToken ?? cookieToken;
  const previewTokenSource = urlToken
    ? "url"
    : cookieToken
      ? "cookie"
      : "none";
  const locale = deps.server.getCookie(STOREFRONT_LOCALE_COOKIE) ?? null;
  const host = deps.server.getRequestHost() ?? null;

  const result = await deps.loadStorefrontBootstrap({
    previewToken,
    previewTokenSource,
    locale,
    host,
  });

  if (result.previewCookie === "set" && previewToken) {
    deps.server.setCookie(THEME_PREVIEW_COOKIE, previewToken, {
      httpOnly: true,
      secure: deps.isProduction,
      sameSite: "lax",
      path: "/",
      maxAge: THEME_PREVIEW_COOKIE_MAX_AGE,
    });
  }
  if (result.previewCookie === "clear") {
    deps.server.deleteCookie(THEME_PREVIEW_COOKIE, { path: "/" });
  }

  return result.bootstrap as Serializable<StorefrontBootstrap>;
}

export const getStorefrontBootstrap = createServerFn({ method: "GET" })
  .validator(inputSchema)
  .handler(async ({ data }): Promise<Serializable<StorefrontBootstrap>> => {
    const [{ loadStorefrontBootstrap }, server] = await Promise.all([
      import("@/server/storefront-bootstrap.server"),
      import("@tanstack/react-start/server"),
    ]);
    return await buildStorefrontBootstrapResponse(data, {
      loadStorefrontBootstrap,
      server,
      isProduction: import.meta.env.PROD,
    });
  });
