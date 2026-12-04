import { describe, expect, it } from "vitest";
import {
  parseThemeManifest,
  parseThemeTemplate,
  type ThemeTemplateKey,
} from "../../packages/theme-sdk/src/index.ts";
import {
  baselineSettings,
  baselineTemplates,
  baselineTheme,
} from "../../apps/edgecart/src/lib/theme/baseline-templates.ts";
import { baselineRegistry } from "../../apps/edgecart/src/components/storefront/theme/registry.tsx";
import { PLUGIN_STOREFRONT_SLOTS } from "../../packages/plugin-blocks/src/index.ts";

const knownSectionTypes = Object.keys(baselineRegistry);
const knownSlots = [
  "product.detail.below",
  "cart.footer",
  "storefront.footer",
  "theme.home.after",
];

describe("baseline theme", () => {
  it("has a valid manifest", () => {
    expect(parseThemeManifest(baselineTheme).id).toBe("edgecart.baseline");
    expect(baselineTheme.runtime).toBe("declarative");
    expect(baselineTheme.slots).toEqual(knownSlots);
  });

  it("defines settings used by the manifest", () => {
    const names = baselineTheme.settings
      .filter((field) => field.type !== "heading")
      .map((field) => field.name);
    expect(names).toEqual(Object.keys(baselineSettings));
  });

  it("has a valid layout template using registered sections", () => {
    expect(() =>
      parseThemeTemplate(
        "layout",
        baselineTemplates.layout,
        { knownSectionTypes }
      )
    ).not.toThrow();
  });

  it("includes the storefront.footer plugin slot in the layout", () => {
    const footerSlot = baselineTemplates.layout.sections.find(
      (section) =>
        section.type === "plugin-slot" &&
        section.settings?.slot === "storefront.footer"
    );
    expect(footerSlot).toBeDefined();
    expect(footerSlot?.zone).toBe("footer");
  });

  it("registers every section used by the baseline templates", () => {
    const used = new Set(
      Object.values(baselineTemplates).flatMap((template) =>
        template.sections.map((section) => section.type)
      )
    );
    for (const type of used) expect(baselineRegistry[type]).toBeDefined();
  });

  it("validates every baseline template against the full registry", () => {
    for (const [key, template] of Object.entries(baselineTemplates)) {
      expect(() =>
        parseThemeTemplate(
          key as ThemeTemplateKey,
          template,
          { knownSectionTypes }
        )
      ).not.toThrow();
    }
  });

  it("only uses host-declared plugin slots", () => {
    for (const template of Object.values(baselineTemplates)) {
      for (const section of template.sections) {
        if (section.type === "plugin-slot") {
          expect(PLUGIN_STOREFRONT_SLOTS).toContain(section.settings?.slot);
        }
      }
    }
  });
});
