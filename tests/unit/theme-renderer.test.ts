import { describe, expect, it, vi } from "vitest";
import type { ErrorInfo } from "react";
import {
  createThemeRegistry,
  resolveThemeCssVars,
  SectionRenderer,
  ThemeDocument,
  ThemeSectionErrorBoundary,
  ThemeTemplate,
} from "../../packages/theme-renderer/src/index.ts";
import type {
  SectionRendererProps,
  ThemeDocumentProps,
  ThemePageContext,
  ThemeSectionProps,
  ThemeTemplateProps,
} from "../../packages/theme-renderer/src/index.ts";
import { parseThemeManifest } from "../../packages/theme-sdk/src/index.ts";
import type {
  ThemeSectionInstance,
  ThemeTemplate as ThemeTemplateType,
} from "../../packages/theme-sdk/src/index.ts";

interface ReactElementLike {
  type: unknown;
  props: Record<string, unknown>;
}

function asElement(value: unknown): ReactElementLike {
  return value as ReactElementLike;
}

function asElements(value: unknown): ReactElementLike[] {
  return value as ReactElementLike[];
}

const context: ThemePageContext = {
  store: {
    id: "store_1",
    name: "Acme",
    logoUrl: null,
    description: null,
  },
  pageType: "index",
  locale: null,
  currencyCode: "USD",
  route: { params: {} },
  theme: {
    id: "acme.bold",
    version: "1.0.0",
    settings: {},
    assetBaseUrl: "/theme",
  },
};

const renderSlot = () => null;
const assetUrl = (path: string) => `/theme/${path}`;

function section(
  overrides: Partial<ThemeSectionInstance> = {}
): ThemeSectionInstance {
  return { id: "hero", type: "hero", ...overrides };
}

const Hero = (_props: ThemeSectionProps) => null;

describe("theme renderer registry", () => {
  it("rejects duplicate section types", () => {
    expect(() =>
      createThemeRegistry([
        {
          type: "hero",
          name: "Hero",
          allowedPageTypes: "*",
          component: Hero,
        },
        {
          type: "hero",
          name: "Hero 2",
          allowedPageTypes: "*",
          component: Hero,
        },
      ])
    ).toThrow(/duplicate section/);
  });

  it("freezes a registry keyed by section type", () => {
    const registry = createThemeRegistry([
      {
        type: "hero",
        name: "Hero",
        allowedPageTypes: ["index"],
        component: Hero,
      },
    ]);
    expect(registry.hero?.name).toBe("Hero");
    expect(Object.isFrozen(registry)).toBe(true);
  });
});

describe("theme renderer tokens", () => {
  it("resolves css variables", () => {
    expect(
      resolveThemeCssVars(
        [
          {
            type: "color",
            name: "colors.primary",
            label: "Primary",
            default: "#000000",
          },
        ],
        { "colors.primary": "#ff0000" }
      )
    ).toEqual({ "--theme-colors-primary": "#ff0000" });
  });
});

describe("SectionRenderer", () => {
  function props(
    registry = createThemeRegistry([])
  ): SectionRendererProps {
    return {
      section: section(),
      registry,
      context,
      renderSlot,
      assetUrl,
    };
  }

  it("returns null for an unknown section type", () => {
    expect(SectionRenderer(props())).toBeNull();
  });

  it("renders the registered component inside an error boundary", () => {
    const registry = createThemeRegistry([
      {
        type: "hero",
        name: "Hero",
        allowedPageTypes: "*",
        component: Hero,
      },
    ]);
    const rendered = asElement(SectionRenderer(props(registry)));
    expect(rendered.type).toBe(ThemeSectionErrorBoundary);

    const child = asElement(rendered.props.children);
    expect(child.type).toBe(Hero);
    expect(child.props.settings).toEqual({});
    expect(child.props.blocks).toEqual([]);
    expect(child.props.context).toBe(context);
  });

  it("returns null when the section is not allowed on the page type", () => {
    const registry = createThemeRegistry([
      {
        type: "hero",
        name: "Hero",
        allowedPageTypes: ["product"],
        component: Hero,
      },
    ]);
    expect(SectionRenderer(props(registry))).toBeNull();
  });

  it("renders when the page type is in allowedPageTypes", () => {
    const registry = createThemeRegistry([
      {
        type: "hero",
        name: "Hero",
        allowedPageTypes: ["index", "search"],
        component: Hero,
      },
    ]);
    expect(SectionRenderer(props(registry))).not.toBeNull();
  });
});

describe("ThemeSectionErrorBoundary", () => {
  it("swallows a failed section", () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const boundary = new ThemeSectionErrorBoundary({
      sectionId: "hero",
      sectionType: "hero",
    });
    expect(
      ThemeSectionErrorBoundary.getDerivedStateFromError()
    ).toEqual({ failed: true });
    boundary.state = { failed: true };
    expect(boundary.render()).toBeNull();
    boundary.componentDidCatch(new Error("boom"), {
      componentStack: "stack",
    } as ErrorInfo);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("ThemeTemplate", () => {
  it("maps sections in order", () => {
    const registry = createThemeRegistry([
      {
        type: "hero",
        name: "Hero",
        allowedPageTypes: "*",
        component: Hero,
      },
    ]);
    const template: ThemeTemplateType = {
      key: "index",
      sections: [
        section({ id: "one" }),
        section({ id: "two", type: "unknown" }),
      ],
    };
    const props: ThemeTemplateProps = {
      template,
      registry,
      context,
      renderSlot,
      assetUrl,
    };
    const rendered = asElement(ThemeTemplate(props));
    const children = asElements(rendered.props.children);
    expect(children).toHaveLength(2);
    expect(children[0]?.type).toBe(SectionRenderer);
    expect(children[0]?.props.section).toBe(template.sections[0]);
    expect(children[1]?.type).toBe(SectionRenderer);
    expect(children[1]?.props.section).toBe(template.sections[1]);
  });
});

describe("ThemeDocument", () => {
  const manifest = parseThemeManifest({
    schemaVersion: 1,
    kind: "theme",
    id: "acme.bold",
    name: "Bold",
    version: "1.0.0",
    engines: { edgecart: "^0.1.0" },
    runtime: "declarative",
    templates: ["index", "layout"],
    assets: { css: "assets/theme.css", js: null },
    settings: [
      {
        type: "color",
        name: "colors.primary",
        label: "Primary",
        default: "#000000",
      },
    ],
  });
  const layout: ThemeTemplateType = {
    key: "layout",
    sections: [{ id: "header", type: "hero" }],
  };
  const registry = createThemeRegistry([
    {
      type: "hero",
      name: "Hero",
      allowedPageTypes: "*",
      component: Hero,
    },
  ]);

  function props(
    overrides: Partial<ThemeDocumentProps> = {}
  ): ThemeDocumentProps {
    return {
      manifest,
      settings: { "colors.primary": "#ff0000" },
      layout,
      registry,
      context,
      children: "content",
      renderSlot,
      assetUrl,
      themeCssHref: "/theme/assets/theme.css",
      ...overrides,
    };
  }

  it("renders the theme wrapper, css link, layout and main content", () => {
    const rendered = asElement(ThemeDocument(props()));
    expect(rendered.type).toBe("div");
    expect(rendered.props.className).toBe("ec-theme");
    expect(rendered.props.style).toEqual({
      "--theme-colors-primary": "#ff0000",
    });
    expect(rendered.props["data-theme-id"]).toBe("acme.bold");
    expect(rendered.props["data-theme-version"]).toBe("1.0.0");

    const children = asElements(rendered.props.children);
    expect(children[0]?.type).toBe("link");
    expect(children[0]?.props.href).toBe("/theme/assets/theme.css");
    expect(children[1]?.type).toBe(ThemeTemplate);

    const main = children.find((child) => child?.type === "main");
    expect(main?.type).toBe("main");
    expect(main?.props.className).toBe("ec-theme-main");
    expect(main?.props.children).toBe("content");
  });

  it("omits the css link and layout when absent", () => {
    const rendered = asElement(
      ThemeDocument(props({ themeCssHref: null, layout: null }))
    );
    const children = asElements(rendered.props.children);
    expect(children[0]).toBeNull();
    expect(children[1]).toBeNull();
    expect(children[2]?.type).toBe("main");
  });

  it("renders header before main, main inside main and footer after main", () => {
    const zoneRegistry = createThemeRegistry([
      {
        type: "zone-header",
        name: "Header",
        allowedPageTypes: "*",
        component: Hero,
      },
      {
        type: "zone-main",
        name: "Main",
        allowedPageTypes: "*",
        component: Hero,
      },
      {
        type: "zone-footer",
        name: "Footer",
        allowedPageTypes: "*",
        component: Hero,
      },
    ]);
    const zoneLayout: ThemeTemplateType = {
      key: "layout",
      sections: [
        { id: "top", type: "zone-header", zone: "header" },
        { id: "implicit", type: "zone-header" },
        { id: "body", type: "zone-main", zone: "main" },
        { id: "bottom", type: "zone-footer", zone: "footer" },
      ],
    };
    const rendered = asElement(
      ThemeDocument(
        props({
          layout: zoneLayout,
          registry: zoneRegistry,
          themeCssHref: null,
        })
      )
    );
    const children = asElements(rendered.props.children);

    function templateSections(child: ReactElementLike | undefined) {
      if (child?.type !== ThemeTemplate) return null;
      return (child.props.template as ThemeTemplateType).sections.map(
        (entry) => entry.id
      );
    }

    const headerIndex = children.findIndex(
      (child) => templateSections(child)?.[0] === "top"
    );
    const mainIndex = children.findIndex((child) => child?.type === "main");
    const footerIndex = children.findIndex(
      (child) => templateSections(child)?.[0] === "bottom"
    );

    expect(headerIndex).toBeGreaterThanOrEqual(0);
    expect(mainIndex).toBeGreaterThanOrEqual(0);
    expect(footerIndex).toBeGreaterThanOrEqual(0);
    expect(headerIndex).toBeLessThan(mainIndex);
    expect(mainIndex).toBeLessThan(footerIndex);
    expect(templateSections(children[headerIndex])).toEqual([
      "top",
      "implicit",
    ]);

    const main = children[mainIndex];
    const mainBody = asElement(main?.props.children);
    const mainChildren = asElements(mainBody.props.children);
    const mainTemplate = mainChildren.find(
      (child) => child?.type === ThemeTemplate
    );
    expect(templateSections(mainTemplate)).toEqual(["body"]);
    expect(mainChildren).toContain("content");
  });
});
