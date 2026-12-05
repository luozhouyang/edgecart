/// <reference types="@cloudflare/vitest-plugin/types" />

import { beforeEach, describe, expect, it } from "vitest";

import { resetDatabase } from "../../integration/helpers";
import { getPage, seedStorefront } from "../helpers";

/**
 * The theme engine kill switch must keep the legacy storefront rendering
 * through SSR. This suite runs against a build with `THEME_ENGINE=off`.
 */
beforeEach(async () => {
  await resetDatabase();
});

describe("storefront SSR with the theme engine off", () => {
  it("renders the legacy shell instead of the themed document", async () => {
    await seedStorefront();

    const page = await getPage("/");

    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.html).toContain("Test product");
    expect(page.html).toContain('class="sticky top-0 z-40');
    expect(page.html).not.toContain('class="ec-theme"');
    expect(page.html).not.toContain('data-theme-id="edgecart.baseline"');
  });

  it("keeps the themed 404 route available", async () => {
    await seedStorefront();

    const page = await getPage("/products/missing-product");

    expect(page.status).toBe(404);
    expect(page.html).toContain("Page not found");
    expect(page.html).not.toContain('data-theme-id="edgecart.baseline"');
  });
});
