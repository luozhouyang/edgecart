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

export const getStorefrontBootstrap = createServerFn({ method: "GET" })
  .validator(inputSchema)
  .handler(async ({ data }): Promise<Serializable<StorefrontBootstrap>> => {
    const [{ loadStorefrontBootstrap }, cookies] = await Promise.all([
      import("@/server/storefront-bootstrap.server"),
      import("@tanstack/react-start/server"),
    ]);
    cookies.setResponseHeader("Cache-Control", "no-store");

    const cookieToken = cookies.getCookie(THEME_PREVIEW_COOKIE) ?? undefined;
    const previewToken = data.previewToken ?? cookieToken;
    const previewTokenSource = data.previewToken
      ? "url"
      : cookieToken
        ? "cookie"
        : "none";
    const locale =
      cookies.getCookie(STOREFRONT_LOCALE_COOKIE) ?? null;

    const result = await loadStorefrontBootstrap({
      previewToken,
      previewTokenSource,
      locale,
    });

    if (result.previewCookie === "set" && previewToken) {
      cookies.setCookie(THEME_PREVIEW_COOKIE, previewToken, {
        httpOnly: true,
        secure: import.meta.env.PROD,
        sameSite: "lax",
        path: "/",
        maxAge: THEME_PREVIEW_COOKIE_MAX_AGE,
      });
    }
    if (result.previewCookie === "clear") {
      cookies.deleteCookie(THEME_PREVIEW_COOKIE, { path: "/" });
    }

    return result.bootstrap as Serializable<StorefrontBootstrap>;
  });
