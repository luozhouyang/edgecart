import { describe, expect, it, vi } from "vitest";
import {
  THEME_PREVIEW_COOKIE,
  THEME_PREVIEW_COOKIE_MAX_AGE,
} from "@/lib/theme/preview-cookie";
import {
  buildStorefrontBootstrapResponse,
  type StorefrontBootstrapResponseDeps,
} from "@/lib/storefront/bootstrap";
import type { StorefrontBootstrap } from "@/lib/storefront/bootstrap-types";
import { STOREFRONT_LOCALE_COOKIE } from "@/lib/storefront/locale";

const bootstrap = {
  config: {
    store: {
      id: "str_test",
      name: "Test",
      handle: "test",
      description: null,
      logoUrl: null,
    },
    defaultRegion: null,
    defaultCurrencyCode: "usd",
    supportedLocales: [],
    publishableKey: "pk_test",
  },
  theme: { themeId: "edgecart.baseline", source: "builtin" },
  engineEnabled: true,
  locale: null,
  preview: null,
  themeFallback: false,
} as unknown as StorefrontBootstrap;

function serverDeps(
  getCookie: (name: string) => string | undefined
): {
  deps: StorefrontBootstrapResponseDeps["server"];
  setCookie: ReturnType<typeof vi.fn>;
  deleteCookie: ReturnType<typeof vi.fn>;
  setResponseHeader: ReturnType<typeof vi.fn>;
} {
  const setCookie = vi.fn();
  const deleteCookie = vi.fn();
  const setResponseHeader = vi.fn();
  return {
    deps: {
      getCookie,
      setCookie,
      deleteCookie,
      getRequestHost: () => "shop.test",
      setResponseHeader,
    } as unknown as StorefrontBootstrapResponseDeps["server"],
    setCookie,
    deleteCookie,
    setResponseHeader,
  };
}

describe("buildStorefrontBootstrapResponse", () => {
  it("sets no-store and stores a URL token in an HttpOnly cookie", async () => {
    const server = serverDeps(() => undefined);
    const loadStorefrontBootstrap = vi.fn(async () => ({
      bootstrap,
      previewCookie: "set" as const,
    }));

    const result = await buildStorefrontBootstrapResponse(
      { previewToken: "tok_url" },
      {
        loadStorefrontBootstrap,
        server: server.deps,
        isProduction: false,
      }
    );

    expect(result).toBe(bootstrap);
    expect(server.setResponseHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "no-store"
    );
    expect(loadStorefrontBootstrap).toHaveBeenCalledWith({
      previewToken: "tok_url",
      previewTokenSource: "url",
      locale: null,
      host: "shop.test",
    });
    expect(server.setCookie).toHaveBeenCalledWith(
      THEME_PREVIEW_COOKIE,
      "tok_url",
      {
        httpOnly: true,
        secure: false,
        sameSite: "lax",
        path: "/",
        maxAge: THEME_PREVIEW_COOKIE_MAX_AGE,
      }
    );
  });

  it("falls back to the preview cookie and clears it when asked", async () => {
    const server = serverDeps((name) =>
      name === THEME_PREVIEW_COOKIE
        ? "tok_cookie"
        : name === STOREFRONT_LOCALE_COOKIE
          ? "fr"
          : undefined
    );
    const loadStorefrontBootstrap = vi.fn(async () => ({
      bootstrap,
      previewCookie: "clear" as const,
    }));

    await buildStorefrontBootstrapResponse(
      {},
      {
        loadStorefrontBootstrap,
        server: server.deps,
        isProduction: false,
      }
    );

    expect(server.setResponseHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "no-store"
    );
    expect(loadStorefrontBootstrap).toHaveBeenCalledWith({
      previewToken: "tok_cookie",
      previewTokenSource: "cookie",
      locale: "fr",
      host: "shop.test",
    });
    expect(server.deleteCookie).toHaveBeenCalledWith(THEME_PREVIEW_COOKIE, {
      path: "/",
    });
    expect(server.setCookie).not.toHaveBeenCalled();
  });

  it("ignores an empty URL token and uses the preview cookie", async () => {
    const server = serverDeps((name) =>
      name === THEME_PREVIEW_COOKIE ? "tok_cookie" : undefined
    );
    const loadStorefrontBootstrap = vi.fn(async () => ({
      bootstrap,
      previewCookie: null,
    }));

    await buildStorefrontBootstrapResponse(
      { previewToken: "" },
      {
        loadStorefrontBootstrap,
        server: server.deps,
        isProduction: false,
      }
    );

    expect(loadStorefrontBootstrap).toHaveBeenCalledWith({
      previewToken: "tok_cookie",
      previewTokenSource: "cookie",
      locale: null,
      host: "shop.test",
    });
  });

  it("marks the preview cookie Secure in production", async () => {
    const server = serverDeps(() => undefined);
    const loadStorefrontBootstrap = vi.fn(async () => ({
      bootstrap,
      previewCookie: "set" as const,
    }));

    await buildStorefrontBootstrapResponse(
      { previewToken: "tok_url" },
      {
        loadStorefrontBootstrap,
        server: server.deps,
        isProduction: true,
      }
    );

    expect(server.setCookie).toHaveBeenCalledWith(
      THEME_PREVIEW_COOKIE,
      "tok_url",
      expect.objectContaining({ secure: true, httpOnly: true })
    );
  });
});
