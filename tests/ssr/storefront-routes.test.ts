/// <reference types="@cloudflare/vitest-plugin/types" />

import { beforeEach, describe, expect, it } from "vitest";

import { store, storeMember } from "../../packages/commerce/src/index.ts";
import { resetDatabase } from "../integration/helpers";
import { getPage, seedStorefront, ssrDb } from "./helpers";

/**
 * Route-level SSR tests. These fetch the built TanStack Start worker through
 * the Workers runtime, so the real router, loaders, server functions, and
 * document renderer run instead of calling services directly.
 */
beforeEach(async () => {
  await resetDatabase();
});

describe("storefront route-level SSR", () => {
  it("renders the home page with store data, metadata, and no-store headers", async () => {
    await seedStorefront();

    const page = await getPage("/");

    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.html).toMatch(/<html lang="en"/);
    expect(page.html).toContain("<title>Test store — Shop</title>");
    expect(page.html).toContain('name="description"');
    expect(page.html).toContain("A test storefront");
    expect(page.html).toContain("Test product");
  });

  it("renders product metadata and details for a known handle", async () => {
    await seedStorefront();

    const page = await getPage("/products/test-product");

    expect(page.status).toBe(200);
    expect(page.html).toContain("<title>Test product — Shop</title>");
    expect(page.html).toContain('property="og:type" content="product"');
    expect(page.html).toContain("Test product");
  });

  it("renders the themed 404 page with a 404 status", async () => {
    await seedStorefront();

    const page = await getPage("/products/missing-product");

    expect(page.status).toBe(404);
    expect(page.html).toContain("<title>Product not found — Shop</title>");
    expect(page.html).toContain("Page not found");
    expect(page.headers.get("cache-control")).toBe("no-store");
  });

  it("uses the request host to select the storefront", async () => {
    await seedStorefront();
    const db = ssrDb();
    await db.insert(store).values({
      id: "str_ssr_second",
      name: "Second Store",
      handle: "second-store",
      domain: "second.example.com",
      status: "active",
    });
    await db.insert(storeMember).values({
      id: "stmem_ssr_second",
      storeId: "str_ssr_second",
      userId: "user_owner_second",
      role: "owner",
    });

    const page = await getPage("/", undefined, "second.example.com");

    expect(page.status).toBe(200);
    expect(page.html).toContain("<title>Second Store — Shop</title>");
    expect(page.html).not.toContain("Test product");
  });
});
