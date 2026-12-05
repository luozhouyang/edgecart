import { describe, expect, it, vi } from "vitest";
import {
  groupThemeIssues,
  openPreviewPopup,
  parseTemplateDraft,
  summarizeThemeSections,
  themeCompatibilityWarnings,
  themeEditorKey,
  themeTemplateDraft,
  themeTemplateSaveKeys,
  themeTemplateSummaries,
} from "@/lib/theme/admin-ui";

describe("groupThemeIssues", () => {
  it("groups validation issues by path", () => {
    const grouped = groupThemeIssues([
      {
        severity: "error",
        code: "X",
        path: "templates/index.json",
        message: "bad",
      },
      {
        severity: "warning",
        code: "Y",
        path: "templates/index.json",
        message: "hmm",
      },
    ]);
    expect(grouped["templates/index.json"]).toHaveLength(2);
  });

  it("falls back to the theme bucket when no path is present", () => {
    const grouped = groupThemeIssues([
      { severity: "error", code: "Z", message: "package is empty" },
    ]);
    expect(grouped.theme).toHaveLength(1);
    expect(grouped.theme?.[0]?.code).toBe("Z");
  });
});

describe("theme template save keys", () => {
  const keys = ["published", "savedDraft", "changed"];
  const initialDrafts = {
    published: '{"sections":[]}',
    savedDraft: '{"sections":[{"id":"draft"}]}',
    changed: '{"sections":[]}',
  };
  const drafts = {
    ...initialDrafts,
    changed: '{"sections":[{"id":"updated"}]}',
  };

  it("publishes saved drafts but not untouched published-only overrides", () => {
    expect(
      themeTemplateSaveKeys({
        keys,
        drafts: initialDrafts,
        initialDrafts,
        draftKeys: ["savedDraft"],
        mode: "publish",
      })
    ).toEqual(["savedDraft"]);
  });

  it("saves only changed keys in draft mode", () => {
    expect(
      themeTemplateSaveKeys({
        keys,
        drafts,
        initialDrafts,
        draftKeys: ["savedDraft"],
        mode: "draft",
      })
    ).toEqual(["changed"]);
  });

  it("includes changed keys in both modes", () => {
    for (const mode of ["draft", "publish"] as const) {
      expect(
        themeTemplateSaveKeys({
          keys,
          drafts,
          initialDrafts,
          draftKeys: ["savedDraft"],
          mode,
        })
      ).toContain("changed");
    }
  });
});

describe("theme template summaries", () => {
  it("reads section id, type and zone from a template", () => {
    expect(
      summarizeThemeSections({
        sections: [
          { id: "header", type: "site-header" },
          { id: "hero", type: "hero", zone: "main" },
          { id: "footer", type: "site-footer", zone: "footer" },
          { id: 42, type: "ignored" },
        ],
      })
    ).toEqual([
      { id: "header", type: "site-header", zone: "header" },
      { id: "hero", type: "hero", zone: "main" },
      { id: "footer", type: "site-footer", zone: "footer" },
    ]);
  });

  it("prefers overrides over release templates and lists every page type", () => {
    const summaries = themeTemplateSummaries(
      {
        index: {
          key: "index",
          sections: [{ id: "release-hero", type: "hero" }],
        },
      },
      {
        index: {
          key: "index",
          sections: [{ id: "override-hero", type: "hero" }],
        },
        cart: {
          key: "cart",
          sections: [{ id: "cart", type: "cart-page", zone: "main" }],
        },
      }
    );

    const index = summaries.find((summary) => summary.key === "index");
    expect(index?.source).toBe("override");
    expect(index?.sections.map((section) => section.id)).toEqual([
      "override-hero",
    ]);

    const product = summaries.find((summary) => summary.key === "product");
    expect(product?.source).toBe("none");
    expect(product?.sections).toEqual([]);

    expect(summaries.map((summary) => summary.key)).toContain("layout");
    expect(summaries.map((summary) => summary.key)).toContain("404");
  });

  it("prefers draft overrides and labels their source", () => {
    const summaries = themeTemplateSummaries(
      {
        index: {
          key: "index",
          sections: [{ id: "release", type: "hero" }],
        },
      },
      {
        index: {
          key: "index",
          sections: [{ id: "published", type: "hero" }],
        },
      },
      {
        index: {
          key: "index",
          sections: [{ id: "draft", type: "hero" }],
        },
      }
    );

    const index = summaries.find((summary) => summary.key === "index");
    expect(index?.source).toBe("draft");
    expect(index?.sections.map((section) => section.id)).toEqual(["draft"]);
  });

  it("formats and parses template drafts", () => {
    const text = themeTemplateDraft({
      key: "index",
      sections: [{ id: "hero", type: "hero" }],
    });
    expect(parseTemplateDraft(text).ok).toBe(true);

    const parsed = parseTemplateDraft('{"sections":[]}');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.sections).toEqual([]);
    }
  });

  it("rejects malformed template drafts", () => {
    expect(parseTemplateDraft("not json")).toEqual({
      ok: false,
      error: "Template must be valid JSON.",
    });
    expect(parseTemplateDraft("[]")).toEqual({
      ok: false,
      error: "Template must be a JSON object.",
    });
    expect(parseTemplateDraft('{"key":"index"}')).toEqual({
      ok: false,
      error: 'Template must include a "sections" array.',
    });
  });
});

it("warns when a manifest declares extends", () => {
  const warnings = themeCompatibilityWarnings({
    schemaVersion: 1,
    kind: "theme",
    id: "acme.child",
    name: "Child",
    version: "1.0.0",
    engines: { edgecart: "^0.1.0" },
    runtime: "declarative",
    extends: "edgecart.baseline",
    capabilities: [],
    allowedHosts: [],
    settings: [],
    templates: ["index"],
    slots: [],
    assets: { css: "assets/theme.css", js: null },
  });
  expect(warnings).toEqual([
    'This theme declares "extends"; inheritance is not supported and is ignored.',
  ]);
});

describe("openPreviewPopup", () => {
  it("opens synchronously and detaches the opener", () => {
    const popup = {
      opener: {} as Window | null,
      location: { href: "" },
      close: vi.fn(),
    };
    const open = vi.fn(() => popup);
    vi.stubGlobal("window", { open });
    try {
      expect(openPreviewPopup()).toBe(popup);
      expect(open).toHaveBeenCalledWith("", "_blank");
      expect(popup.opener).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns null when the browser blocks the popup", () => {
    vi.stubGlobal("window", { open: vi.fn(() => null) });
    try {
      expect(openPreviewPopup()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("themeEditorKey", () => {
  it("ignores save timestamps and changes when the release changes", () => {
    const beforeSave = {
      id: "inst_1",
      releaseId: "rel_1",
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    const afterSave = {
      ...beforeSave,
      updatedAt: new Date("2026-01-02T00:00:00Z"),
    };
    expect(themeEditorKey(beforeSave)).toBe(themeEditorKey(afterSave));
    expect(themeEditorKey(beforeSave)).not.toBe(
      themeEditorKey({ ...beforeSave, releaseId: "rel_2" })
    );
  });
});
