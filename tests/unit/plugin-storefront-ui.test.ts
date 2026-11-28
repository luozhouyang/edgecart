import { describe, expect, test } from "vitest";

import {
  parseStorefrontConfig,
  type FormBlock,
  type FormField,
} from "../../packages/plugin-blocks/src/index.ts";
import {
  capPluginUiResponse,
  findPluginFormBlock,
  jsonByteLength,
  MAX_PLUGIN_FORM_BYTES,
  MAX_PLUGIN_UI_BYTES,
  readStorefrontActionOutcome,
  resolvePluginIframeSrc,
  validatePluginFormValues,
  type StorefrontPluginUi,
} from "../../apps/edgecart/src/lib/storefront/plugin-ui.ts";
import {
  frameAncestors,
  handlePluginAssetRequest,
  parsePluginAssetPath,
  type PluginAssetsEnv,
} from "../../apps/edgecart-plugin-assets/src/index.ts";

function entry(
  index: number,
  textLength = 10
): StorefrontPluginUi {
  return {
    install_id: `plin_${index}`,
    plugin_id: `acme.plugin${index}`,
    version: "1.0.0",
    slots: {
      "cart.footer": [
        {
          type: "text",
          text: "x".repeat(textLength),
        },
      ],
    },
  };
}

function fieldsFromSlots(slots: unknown): FormField[] {
  const config = parseStorefrontConfig({ slots });
  const blocks = config.slots["cart.footer"] ?? [];
  const form = blocks.find((block) => block.type === "form") as
    | FormBlock
    | undefined;
  if (!form) throw new Error("test form was not parsed");
  return form.fields;
}

const feedbackSlots = {
  "cart.footer": [
    {
      type: "form",
      formId: "feedback",
      title: "Feedback",
      fields: [
        { name: "name", label: "Name", type: "text", required: true },
        { name: "email", label: "Email", type: "email" },
        { name: "rating", label: "Rating", type: "number" },
        {
          name: "topic",
          label: "Topic",
          type: "select",
          options: [
            { label: "Shipping", value: "shipping" },
            { label: "Returns", value: "returns" },
          ],
        },
        { name: "notes", label: "Notes", type: "textarea" },
        { name: "subscribe", label: "Subscribe", type: "checkbox" },
      ],
    },
  ],
};

describe("storefront slot config", () => {
  test("parses host-owned slots with forms and iframes", () => {
    const config = parseStorefrontConfig({
      slots: {
        "product.detail.below": [
          { type: "heading", text: "Details", level: 2 },
          {
            type: "iframe",
            src: "/plugins/acme.loyalty/app.html",
            title: "Loyalty",
            height: 320,
          },
        ],
      },
    });

    expect(Object.keys(config.slots)).toEqual(["product.detail.below"]);
    expect(config.slots["product.detail.below"]).toHaveLength(2);
  });

  test("rejects unknown slots", () => {
    expect(() =>
      parseStorefrontConfig({ slots: { "host.everywhere": [] } })
    ).toThrow(/is not a host slot/);
  });

  test("caps the number of installations", () => {
    const entries = Array.from({ length: 40 }, (_, index) =>
      entry(index)
    );
    const response = capPluginUiResponse(entries);
    expect(response.plugins).toHaveLength(32);
    expect(response.plugins[0].install_id).toBe("plin_0");
  });

  test("skips an oversized plugin without dropping later small ones", () => {
    const response = capPluginUiResponse(
      [
        entry(0, 2_000),
        entry(1, 10),
        entry(2, 10),
      ],
      { maxPlugins: 10, maxBytes: 900 }
    );

    expect(
      response.plugins.map((plugin) => plugin.install_id)
    ).toEqual(["plin_1", "plin_2"]);
    expect(jsonByteLength(JSON.stringify(response))).toBeLessThanOrEqual(
      900
    );
  });

  test("enforces the default byte budget", () => {
    const response = capPluginUiResponse([
      entry(0, MAX_PLUGIN_UI_BYTES),
      entry(1, 10),
    ]);
    expect(response.plugins.map((plugin) => plugin.plugin_id)).toEqual([
      "acme.plugin1",
    ]);
  });

  test("enforces the manifest host policy for external iframes", () => {
    const config = {
      slots: {
        "cart.footer": [
          {
            type: "iframe",
            src: "https://widgets.example.com/app",
            title: "Widget",
          },
        ],
      },
    };
    expect(
      parseStorefrontConfig(config, {
        allowedHosts: ["widgets.example.com"],
        isHostDenied: () => false,
      }).slots["cart.footer"]
    ).toHaveLength(1);
    expect(() =>
      parseStorefrontConfig(config, {
        allowedHosts: ["other.example.com"],
        isHostDenied: () => false,
      })
    ).toThrow(/host/);
    expect(() => parseStorefrontConfig(config)).toThrow(/host/);
    expect(() =>
      parseStorefrontConfig(config, {
        allowedHosts: ["widgets.example.com"],
        isHostDenied: () => true,
      })
    ).toThrow(/host/);
    expect(
      parseStorefrontConfig(
        {
          slots: {
            "cart.footer": [
              { type: "iframe", src: "/plugins/acme/app.html", title: "Local" },
            ],
          },
        },
        { allowedHosts: [], isHostDenied: () => true }
      ).slots["cart.footer"]
    ).toHaveLength(1);
  });

  test("resolves relative iframes only when an origin is configured", () => {
    expect(
      resolvePluginIframeSrc(
        "/plugins/acme.loyalty/app.html",
        "https://assets.example.com"
      )
    ).toBe("https://assets.example.com/plugins/acme.loyalty/app.html");
    expect(
      resolvePluginIframeSrc("/plugins/acme.loyalty/app.html", undefined)
    ).toBe("/plugins/acme.loyalty/app.html");
    expect(
      resolvePluginIframeSrc(
        "https://shop.example.com/page",
        "https://assets.example.com"
      )
    ).toBe("https://shop.example.com/page");
    expect(
      resolvePluginIframeSrc(
        "//evil.example.com/app.html",
        "https://assets.example.com"
      )
    ).toBe("//evil.example.com/app.html");
    expect(
      resolvePluginIframeSrc("/plugins/acme.loyalty/app.html", "not a url")
    ).toBe("/plugins/acme.loyalty/app.html");
  });

  test("finds a form by id across slots", () => {
    const config = parseStorefrontConfig({ slots: feedbackSlots });
    expect(findPluginFormBlock(config.slots, "feedback")?.formId).toBe(
      "feedback"
    );
    expect(findPluginFormBlock(config.slots, "missing")).toBeNull();
  });
});

describe("storefront form validation", () => {
  const fields = fieldsFromSlots(feedbackSlots);

  test("accepts and types declared values", () => {
    const result = validatePluginFormValues(fields, {
      name: "Ada",
      email: "ada@example.com",
      rating: 5,
      topic: "shipping",
      notes: "Fast delivery",
      subscribe: true,
    });

    expect(result).toEqual({
      ok: true,
      values: {
        name: "Ada",
        email: "ada@example.com",
        rating: 5,
        topic: "shipping",
        notes: "Fast delivery",
        subscribe: true,
      },
    });
  });

  test("omits empty optional fields", () => {
    const result = validatePluginFormValues(fields, { name: "Ada" });
    expect(result).toEqual({ ok: true, values: { name: "Ada" } });
  });

  test("rejects missing required, unknown and invalid values", () => {
    const missing = validatePluginFormValues(fields, {});
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errors).toContain("Name is required");
    }

    const unknown = validatePluginFormValues(fields, {
      name: "Ada",
      admin: true,
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.errors).toContain("Unknown field: admin");
    }

    const wrongType = validatePluginFormValues(fields, {
      name: "Ada",
      rating: "five",
      subscribe: "yes",
    });
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) {
      expect(wrongType.errors).toContain("Rating must be a number");
      expect(wrongType.errors).toContain(
        "Subscribe must be true or false"
      );
    }

    const badEmail = validatePluginFormValues(fields, {
      name: "Ada",
      email: "not-an-email",
    });
    expect(badEmail.ok).toBe(false);

    const badOption = validatePluginFormValues(fields, {
      name: "Ada",
      topic: "billing",
    });
    expect(badOption.ok).toBe(false);
    if (!badOption.ok) {
      expect(badOption.errors).toContain(
        "Topic must be one of the allowed options"
      );
    }
  });

  test("bounds string lengths and the whole payload", () => {
    const tooLong = validatePluginFormValues(fields, {
      name: "Ada",
      notes: "x".repeat(4_001),
    });
    expect(tooLong.ok).toBe(false);

    const oversizedFields = fieldsFromSlots({
      "cart.footer": [
        {
          type: "form",
          formId: "big",
          fields: Array.from({ length: 6 }, (_, index) => ({
            name: `note_${index}`,
            label: `Note ${index}`,
            type: "textarea",
          })),
        },
      ],
    });
    const values = Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => [
        `note_${index}`,
        "y".repeat(3_500),
      ])
    );
    expect(jsonByteLength(JSON.stringify(values))).toBeGreaterThan(
      MAX_PLUGIN_FORM_BYTES
    );
    const oversized = validatePluginFormValues(oversizedFields, values);
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.errors).toContain("Form values are too large");
    }
  });

  test("rejects non-object values", () => {
    expect(validatePluginFormValues(fields, []).ok).toBe(false);
    expect(validatePluginFormValues(fields, null).ok).toBe(false);
  });
});

describe("storefront action results", () => {
  test("unwraps a successful install result", () => {
    const outcome = readStorefrontActionOutcome(
      {
        hook: "storefront:action",
        results: [
          {
            installId: "plin_1",
            ok: true,
            value: { accepted: true },
          },
        ],
        value: [{ accepted: true }],
        errors: [],
      },
      "plin_1"
    );
    expect(outcome).toEqual({
      status: "ok",
      value: { accepted: true },
    });
  });

  test("reports a plugin rejection with a bounded message", () => {
    const outcome = readStorefrontActionOutcome(
      {
        results: [
          {
            installId: "plin_1",
            ok: true,
            value: { ok: false, message: "  Out of stock  " },
          },
        ],
      },
      "plin_1"
    );
    expect(outcome).toEqual({
      status: "rejected",
      message: "Out of stock",
    });

    const noMessage = readStorefrontActionOutcome(
      { results: [{ installId: "plin_1", ok: true, value: { ok: false } }] },
      "plin_1"
    );
    expect(noMessage.status).toBe("rejected");
  });

  test("maps missing and failed invocations", () => {
    expect(
      readStorefrontActionOutcome({ results: [] }, "plin_1")
    ).toEqual({ status: "unavailable" });

    const failed = readStorefrontActionOutcome(
      {
        results: [
          {
            installId: "plin_1",
            ok: false,
            error: { code: "PLUGIN_ERROR", message: "secret internals" },
          },
        ],
      },
      "plin_1"
    );
    expect(failed).toEqual({ status: "failed" });
  });
});

function fakeAssets(objects: Record<string, string>): R2Bucket {
  const encoded = new Map(
    Object.entries(objects).map(([key, value]) => [
      key,
      new TextEncoder().encode(value),
    ])
  );
  return {
    async get(key: string) {
      const bytes = encoded.get(key);
      if (!bytes) return null;
      return {
        size: bytes.byteLength,
        httpEtag: `"${key}"`,
        body: new Blob([bytes]).stream(),
      } as unknown as R2ObjectBody;
    },
    async head(key: string) {
      const bytes = encoded.get(key);
      if (!bytes) return null;
      return {
        size: bytes.byteLength,
        httpEtag: `"${key}"`,
      } as unknown as R2Object;
    },
  } as unknown as R2Bucket;
}

function assetsEnv(origins?: string): PluginAssetsEnv {
  return {
    ASSETS: fakeAssets({
      "plugins/acme.loyalty/app.js": "console.log('ok');",
      "plugins/acme.loyalty/app.html": "<!doctype html><p>hi</p>",
      "plugins/acme.loyalty/style.css": "body{color:red}",
    }),
    ...(origins === undefined ? {} : { STOREFRONT_ORIGINS: origins }),
  };
}

describe("plugin asset worker", () => {
  test("serves an unversioned asset with revalidation", async () => {
    const response = await handlePluginAssetRequest(
      new Request("https://assets.example.com/plugins/acme.loyalty/app.js"),
      assetsEnv()
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "text/javascript; charset=utf-8"
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe(
      "cross-origin"
    );
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=0, must-revalidate"
    );
    expect(response.headers.get("ETag")).toBe('"plugins/acme.loyalty/app.js"');
    expect(await response.text()).toContain("console.log");
  });

  test("serves a versioned asset immutably and answers ETag revalidation", async () => {
    const version = encodeURIComponent("plugins/acme.loyalty/app.js");
    const versioned = await handlePluginAssetRequest(
      new Request(
        `https://assets.example.com/plugins/acme.loyalty/app.js?v=${version}`
      ),
      assetsEnv()
    );
    expect(versioned.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable"
    );

    const arbitrary = await handlePluginAssetRequest(
      new Request(
        "https://assets.example.com/plugins/acme.loyalty/app.js?v=1.2.3"
      ),
      assetsEnv()
    );
    expect(arbitrary.headers.get("Cache-Control")).toBe(
      "public, max-age=0, must-revalidate"
    );

    const revalidated = await handlePluginAssetRequest(
      new Request(
        `https://assets.example.com/plugins/acme.loyalty/app.js?v=${version}`,
        {
          headers: {
            "if-none-match": '"plugins/acme.loyalty/app.js"',
          },
        }
      ),
      assetsEnv()
    );
    expect(revalidated.status).toBe(304);
    expect(await revalidated.text()).toBe("");
  });

  test("answers HEAD without a body", async () => {
    const response = await handlePluginAssetRequest(
      new Request("https://assets.example.com/plugins/acme.loyalty/app.js", {
        method: "HEAD",
      }),
      assetsEnv()
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("18");
    expect(await response.text()).toBe("");
  });

  test("adds the HTML CSP with configured frame ancestors only", async () => {
    const response = await handlePluginAssetRequest(
      new Request("https://assets.example.com/plugins/acme.loyalty/app.html"),
      assetsEnv("https://shop.example.com, https://*.evil.test")
    );

    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors https://shop.example.com");
    expect(csp).not.toContain("*");
  });

  test("defaults frame ancestors to self", async () => {
    expect(frameAncestors(undefined)).toBe("'self'");
    expect(frameAncestors("")).toBe("'self'");
    expect(frameAncestors("https://*.evil.test")).toBe("'self'");
  });

  test("rejects traversal, unknown types and malformed paths", async () => {
    const env = assetsEnv();
    for (const path of [
      "/plugins/acme.loyalty/%2e%2e/secret.js",
      "/plugins/acme.loyalty/a/../b.js",
      "/plugins/acme.loyalty/",
      "/plugins/acme.loyalty/script.exe",
      "/plugins/acme.loyalty/.js",
      "/plugins/Acme.Loyalty/app.js",
      "/plugins/acme.loyalty/../../etc/passwd.js",
    ]) {
      const response = await handlePluginAssetRequest(
        new Request(`https://assets.example.com${path}`),
        env
      );
      expect(response.status).toBe(404);
    }
  });

  test("parses encoded asset paths and rejects encoded slashes", () => {
    expect(parsePluginAssetPath("/plugins/acme.loyalty/a%20b.js")).toEqual({
      pluginId: "acme.loyalty",
      assetPath: "a b.js",
      contentType: "text/javascript; charset=utf-8",
    });
    expect(
      parsePluginAssetPath("/plugins/acme.loyalty/a%2Fb.js")
    ).toBeNull();
  });

  test("rejects non-read methods", async () => {
    const response = await handlePluginAssetRequest(
      new Request("https://assets.example.com/plugins/acme.loyalty/app.js", {
        method: "POST",
      }),
      assetsEnv()
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET, HEAD");
  });
});
