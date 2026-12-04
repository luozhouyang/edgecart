import { describe, expect, it } from "vitest";
import {
  ThemeManifestError,
  computeThemeManifestHash,
  computeThemeTrustHash,
  mergeThemeTemplates,
  parseThemeManifest,
  parseThemeSettingsSchema,
  parseThemeTemplate,
  themeSettingsToCssVars,
  validateThemeSettings,
} from "../../packages/theme-sdk/src/index.ts";

const valid = {
  schemaVersion: 1,
  kind: "theme",
  id: "acme.bold",
  name: "Bold",
  version: "1.0.0",
  engines: { edgecart: "^0.1.0" },
  runtime: "declarative",
  templates: ["index", "product", "layout"],
  assets: { css: "assets/theme.css", js: null },
};

describe("theme manifest", () => {
  it("accepts a minimal declarative theme", () => {
    const manifest = parseThemeManifest(valid);
    expect(manifest.id).toBe("acme.bold");
    expect(manifest.settings).toEqual([]);
    expect(manifest.slots).toEqual([]);
  });

  it("rejects unknown fields", () => {
    expect(() =>
      parseThemeManifest({ ...valid, extra: true })
    ).toThrow(ThemeManifestError);
  });

  it("rejects JavaScript in v1", () => {
    expect(() =>
      parseThemeManifest({
        ...valid,
        assets: { css: "assets/theme.css", js: "assets/theme.js" },
      })
    ).toThrow(/assets.js/);
  });

  it("rejects an invalid engine range", () => {
    expect(() =>
      parseThemeManifest({
        ...valid,
        engines: { edgecart: "not-a-range" },
      })
    ).toThrow(/engines.edgecart/);
  });

  it("rejects declarative capabilities", () => {
    expect(() =>
      parseThemeManifest({
        ...valid,
        capabilities: ["catalog:read"],
      })
    ).toThrow(/capabilities/);
  });
});

const schema = parseThemeSettingsSchema([
  {
    type: "color",
    name: "colors.primary",
    label: "Primary",
    default: "#111827",
  },
  {
    type: "range",
    name: "layout.radius",
    label: "Radius",
    min: 0,
    max: 24,
    step: 2,
    default: 8,
  },
  {
    type: "select",
    name: "layout.width",
    label: "Width",
    default: "wide",
    options: [
      { label: "Wide", value: "wide" },
      { label: "Narrow", value: "narrow" },
    ],
  },
]);

describe("theme settings", () => {
  it("applies defaults and rejects bad values", () => {
    const good = validateThemeSettings(schema, {
      "colors.primary": "#ff0000",
    });
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.values["layout.width"]).toBe("wide");

    const bad = validateThemeSettings(schema, {
      "colors.primary": "red",
    });
    expect(bad.ok).toBe(false);
  });

  it("rejects unsafe image and font values and defaults", () => {
    expect(() =>
      parseThemeSettingsSchema([
        {
          type: "image",
          name: "brand.logo",
          label: "Logo",
          default: "https://evil.example/logo.png",
        },
      ])
    ).toThrow(/relative asset path/);

    expect(() =>
      parseThemeSettingsSchema([
        {
          type: "font",
          name: "brand.font",
          label: "Font",
          default: "javascript:alert(1)",
        },
      ])
    ).toThrow(/relative asset path/);

    const assetSchema = parseThemeSettingsSchema([
      { type: "image", name: "brand.logo", label: "Logo" },
      { type: "font", name: "brand.font", label: "Font" },
    ]);

    for (const value of [
      "javascript:alert(1)",
      "data:image/svg+xml;base64,AAAA",
      "http://evil.example/logo.png",
      "https://evil.example/logo.png",
      "//evil.example/logo.png",
    ]) {
      expect(
        validateThemeSettings(assetSchema, { "brand.logo": value }).ok
      ).toBe(false);
      expect(
        validateThemeSettings(assetSchema, { "brand.font": value }).ok
      ).toBe(false);
    }

    expect(
      validateThemeSettings(assetSchema, {
        "brand.logo": "assets/logo.png",
        "brand.font": "inter",
      })
    ).toEqual({
      ok: true,
      values: { "brand.logo": "assets/logo.png", "brand.font": "inter" },
    });
  });

  it("derives css variables", () => {
    const vars = themeSettingsToCssVars(schema, {
      "colors.primary": "#ff0000",
      "layout.radius": 12,
    });
    expect(vars["--theme-colors-primary"]).toBe("#ff0000");
    expect(vars["--theme-layout-radius"]).toBe("12");
  });
});

describe("theme templates", () => {
  it("parses sections and blocks", () => {
    const template = parseThemeTemplate(
      "index",
      {
        sections: [
          { id: "hero", type: "hero", settings: { heading: "Hi" } },
          {
            id: "slot",
            type: "plugin-slot",
            settings: { slot: "theme.home.after" },
          },
        ],
      },
      { knownSectionTypes: ["hero", "plugin-slot"] }
    );
    expect(template.sections).toHaveLength(2);
  });

  it("rejects unknown section types", () => {
    expect(() =>
      parseThemeTemplate(
        "index",
        { sections: [{ id: "x", type: "nope" }] },
        { knownSectionTypes: ["hero"] }
      )
    ).toThrow(/unknown section/);
  });

  it("merges child templates over base", () => {
    const base = parseThemeTemplate("index", {
      sections: [{ id: "a", type: "hero" }],
    });
    const child = parseThemeTemplate("index", {
      sections: [{ id: "b", type: "rich-text" }],
    });
    expect(
      mergeThemeTemplates(base, child).sections.map((s) => s.id)
    ).toEqual(["b"]);
  });
});

describe("theme hashes", () => {
  const base = parseThemeManifest(valid);

  it("is stable", async () => {
    expect(await computeThemeManifestHash(base)).toBe(
      await computeThemeManifestHash(base)
    );
    expect(await computeThemeTrustHash(base)).toBe(
      await computeThemeTrustHash(base)
    );
  });

  it("changes when the trust contract changes", async () => {
    const changed = parseThemeManifest({
      ...valid,
      slots: ["theme.home.after"],
    });
    expect(await computeThemeTrustHash(changed)).not.toBe(
      await computeThemeTrustHash(base)
    );
  });
});
