import { describe, expect, test } from "vitest";

import { parsePluginManifest } from "../../packages/plugin-sdk/src/index.ts";
import {
  ADMIN_MAX_ARRAY_ITEMS,
  ADMIN_MAX_DEPTH,
  ADMIN_MAX_PAGES,
  ADMIN_MAX_RESPONSE_BYTES,
  PluginBlockError,
  parseAdminBlockResponse,
  parseAdminConfig,
  parseAdminInteraction,
  parseAdminPages,
  type AdminBlockInput,
  type AdminBlockResponseInput,
  type AdminInteractionInput,
  type AdminPageDefinition,
} from "../../packages/plugin-blocks/src/index.ts";

function expectBlockError(fn: () => void, pattern: RegExp): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PluginBlockError);
    expect((error as Error).message).toMatch(pattern);
    return;
  }
  throw new Error(`Expected PluginBlockError matching ${pattern}`);
}

const pages = ["overview", "jobs", "settings"];
const options = {
  pages,
  allowedHosts: ["cdn.example.com", "*.images.example.com"],
};

function response(
  blocks: AdminBlockInput[],
  extra: Omit<AdminBlockResponseInput, "blocks"> = {}
) {
  return parseAdminBlockResponse({ blocks, ...extra }, options);
}

describe("admin pages", () => {
  test("parses declared pages and defaults to none", () => {
    expect(parseAdminPages(undefined)).toEqual([]);
    expect(
      parseAdminPages([
        { path: "overview", label: "Overview", icon: "layout-dashboard" },
        { path: "jobs", label: "Sync jobs" },
      ])
    ).toEqual([
      { path: "overview", label: "Overview", icon: "layout-dashboard" },
      { path: "jobs", label: "Sync jobs" },
    ]);
    expect(parseAdminConfig({ pages: [{ path: "home", label: "Home" }] }).pages)
      .toHaveLength(1);
  });

  test("rejects duplicates, invalid slugs, unknown fields and excess pages", () => {
    expectBlockError(
      () => parseAdminPages([{ path: "a", label: "A" }, { path: "a", label: "B" }]),
      /unique/
    );
    expectBlockError(
      () => parseAdminPages([{ path: "UPPER", label: "A" }]),
      /slug/
    );
    // `href` is not an admin page field; the untrusted JSON reaches the
    // parser as a non-fresh object so the runtime check owns the rejection.
    const withUnknownField: AdminPageDefinition & { href: string } = {
      path: "a",
      label: "A",
      href: "/x",
    };
    expectBlockError(
      () => parseAdminPages([withUnknownField]),
      /unknown field/
    );
    expectBlockError(
      () =>
        parseAdminPages(
          Array.from({ length: ADMIN_MAX_PAGES + 1 }, (_, index) => ({
            path: `page${index}`,
            label: `Page ${index}`,
          }))
        ),
      /at most/
    );
  });

  test("admin blocks and order panels still reject forms and iframes", () => {
    expectBlockError(
      () =>
        parseAdminConfig({
          blocks: [
            {
              type: "form",
              formId: "x",
              fields: [],
            },
          ],
        }),
      /form/
    );
    expectBlockError(
      () =>
        parseAdminConfig({
          blocks: [
            {
              type: "iframe",
              src: "https://example.com",
              title: "x",
            },
          ],
        }),
      /iframe/
    );
  });
});

describe("admin blocks", () => {
  test("accepts every v1 block and element", () => {
    const parsed = response(
      [
        { type: "header", text: "Orders" },
        { type: "section", text: "Everything", accessory: button("refresh") },
        { type: "divider" },
        { type: "fields", fields: [{ label: "Plan", value: "Pro" }] },
        {
          type: "table",
          block_id: "jobs",
          columns: [
            { key: "id", label: "Job", sortable: true },
            { key: "status", label: "Status", format: "badge" },
            {
              key: "actions",
              label: "",
              format: "element",
            },
          ],
          rows: [
            {
              id: "job_1",
              status: "failed",
              actions: {
                type: "button",
                action_id: "retry",
                label: "Retry",
                value: { job_id: "job_1" },
              },
            },
          ],
          next_cursor: "next",
          empty_text: "No jobs",
        },
        { type: "actions", elements: [button("run"), link("jobs")] },
        {
          type: "stats",
          items: [{ label: "Jobs", value: 12, trend: "up" }],
        },
        {
          type: "form",
          block_id: "settings",
          fields: [
            {
              type: "text_input",
              action_id: "api_url",
              label: "API URL",
              initial_value: "https://api.example.com",
              required: true,
            },
            {
              type: "secret_input",
              action_id: "api_key",
              label: "API key",
              has_value: true,
            },
            {
              type: "toggle",
              action_id: "enabled",
              label: "Enabled",
              initial_value: true,
            },
            {
              type: "select",
              action_id: "mode",
              label: "Mode",
              options: [{ label: "Live", value: "live" }],
            },
            {
              type: "number_input",
              action_id: "limit",
              label: "Limit",
              min: 1,
              max: 10,
            },
            {
              type: "checkbox",
              action_id: "events",
              label: "Events",
              options: [{ label: "Paid", value: "paid" }],
            },
            { type: "date_input", action_id: "since", label: "Since" },
            {
              type: "combobox",
              action_id: "channel",
              label: "Channel",
              options: [{ label: "Web", value: "web" }],
            },
            {
              type: "radio",
              action_id: "scope",
              label: "Scope",
              options: [{ label: "All", value: "all" }],
            },
          ],
          submit: { label: "Save", action_id: "save_settings" },
        },
        {
          type: "image",
          url: "https://cdn.example.com/logo.png",
          alt: "Logo",
        },
        {
          type: "image",
          url: "https://static.images.example.com/logo.png",
          alt: "Logo",
        },
        { type: "context", text: "Read only" },
        {
          type: "columns",
          columns: [[{ type: "header", text: "Left" }], [{ type: "header", text: "Right" }]],
        },
        {
          type: "chart",
          config: {
            chart_type: "timeseries",
            series: [{ name: "Jobs", data: [[1, 2], [2, 4]] }],
          },
        },
        { type: "banner", title: "Warning", variant: "alert" },
        { type: "code", code: "npm test", language: "bash" },
        {
          type: "tab",
          panels: [
            { label: "One", blocks: [{ type: "header", text: "One" }] },
            { label: "Two", blocks: [] },
          ],
          default_tab: 1,
        },
        { type: "empty", title: "Nothing here", actions: [button("create")] },
        {
          type: "accordion",
          label: "Advanced",
          blocks: [{ type: "header", text: "Advanced" }],
        },
      ],
      { toast: { type: "success", message: "Saved" }, refresh: true }
    );

    expect(parsed.blocks).toHaveLength(18);
    expect(parsed.toast).toEqual({ type: "success", message: "Saved" });
    expect(parsed.refresh).toBe(true);
  });

  test("rejects unknown blocks and malformed table/form data", () => {
    const iframeBlock: AdminBlockInput & { src: string } = {
      type: "iframe",
      src: "https://example.com",
    };
    expectBlockError(
      () => response([iframeBlock]),
      /unknown block type/
    );
    expectBlockError(
      () =>
        response([
          {
            type: "table",
            columns: [{ key: "id", label: "ID" }],
            rows: [{ id: { nested: true } }],
          },
        ]),
      /scalar/
    );
    expectBlockError(
      () =>
        response([
          {
            type: "form",
            fields: [
              { type: "text_input", action_id: "x", label: "X" },
              { type: "text_input", action_id: "x", label: "Y" },
            ],
            submit: { label: "Save", action_id: "save" },
          },
        ]),
      /unique/
    );
    expectBlockError(
      () =>
        response([
          {
            type: "form",
            fields: [
              {
                type: "number_input",
                action_id: "x",
                label: "X",
                min: 10,
                max: 1,
              },
            ],
            submit: { label: "Save", action_id: "save" },
          },
        ]),
      /min/
    );
    expectBlockError(
      () =>
        response([
          {
            type: "form",
            fields: [
              {
                type: "toggle",
                action_id: "enabled",
                label: "Enabled",
                condition: { field: "missing", eq: true },
              },
            ],
            submit: { label: "Save", action_id: "save" },
          },
        ]),
      /condition references unknown/
    );
  });

  test("enforces page, URL and image host rules", () => {
    expectBlockError(
      () =>
        response([
          {
            type: "actions",
            elements: [
              {
                type: "link",
                label: "Missing",
                target: { kind: "plugin-page", path: "missing" },
              },
            ],
          },
        ]),
      /declared plugin page/
    );
    expectBlockError(
      () =>
        response([
          {
            type: "actions",
            elements: [
              {
                type: "link",
                label: "Unsafe",
                target: { kind: "external", url: "javascript:alert(1)" },
              },
            ],
          },
        ]),
      /HTTPS/
    );
    expectBlockError(
      () =>
        response([
          {
            type: "image",
            url: "https://evil.example.com/logo.png",
            alt: "Logo",
          },
        ]),
      /host/
    );
    expect(
      response([
        {
          type: "image",
          url: "https://cdn.example.com/logo.png",
          alt: "Logo",
        },
      ]).blocks
    ).toHaveLength(1);
  });

  test("applies the destination policy to images and external links", () => {
    const deniedOptions = {
      pages,
      allowedHosts: ["localhost", "cdn.example.com"],
      isHostDenied: (hostname: string) => hostname === "localhost",
    };
    expectBlockError(
      () =>
        parseAdminBlockResponse(
          {
            blocks: [
              {
                type: "image",
                url: "https://localhost/logo.png",
                alt: "Logo",
              },
            ],
          },
          deniedOptions
        ),
      /host/
    );
    expectBlockError(
      () =>
        parseAdminBlockResponse(
          {
            blocks: [
              {
                type: "actions",
                elements: [
                  {
                    type: "link",
                    label: "Local",
                    target: {
                      kind: "external",
                      url: "https://localhost:8443/console",
                    },
                  },
                ],
              },
            ],
          },
          deniedOptions
        ),
      /host/
    );
  });

  test("allows any image host with unrestricted network access", () => {
    const parsed = parseAdminBlockResponse(
      {
        blocks: [
          {
            type: "image",
            url: "https://anywhere.example.org/logo.png",
            alt: "Logo",
          },
        ],
      },
      { pages: [], allowedHosts: [], unlimitedHosts: true }
    );
    expect(parsed.blocks).toHaveLength(1);
  });

  test("enforces response size, depth, array and node budgets", () => {
    expectBlockError(
      () =>
        response(
          Array.from({ length: 5 }, () => ({
            type: "code",
            code: "x".repeat(60 * 1024),
          }))
        ),
      new RegExp(String(ADMIN_MAX_RESPONSE_BYTES))
    );

    let nested: AdminBlockInput = { type: "header", text: "Deep" };
    for (let index = 0; index < ADMIN_MAX_DEPTH + 1; index += 1) {
      nested = { type: "accordion", label: `Level ${index}`, blocks: [nested] };
    }
    expectBlockError(() => response([nested]), /nested too deeply/);

    expectBlockError(
      () =>
        response([
          {
            type: "table",
            columns: [{ key: "id", label: "ID" }],
            rows: Array.from({ length: ADMIN_MAX_ARRAY_ITEMS + 1 }, (_, index) => ({
              id: index,
            })),
          },
        ]),
      /at most/
    );

    expectBlockError(
      () =>
        response(
          Array.from({ length: 100 }, () => ({
            type: "columns",
            columns: Array.from({ length: 4 }, () =>
              Array.from({ length: 10 }, () => ({
                type: "section",
                text: "x",
              }))
            ),
          }))
        ),
      /too many nodes/
    );
  });

  test("validates the response envelope", () => {
    expectBlockError(
      () => parseAdminBlockResponse({ blocks: [], toast: { type: "nope", message: "x" } }, options),
      /toast.type/
    );
    expectBlockError(
      () =>
        parseAdminBlockResponse(
          { blocks: [], navigate: { kind: "plugin-page", path: "missing" } },
          options
        ),
      /declared plugin page/
    );
  });
});

describe("admin interactions", () => {
  test("parses page loads and actions", () => {
    expect(
      parseAdminInteraction(
        {
          type: "page_load",
          page: "jobs",
          query: { cursor: "next", sort: "created_at", direction: "desc" },
        },
        { pages }
      )
    ).toMatchObject({ type: "page_load", page: "jobs" });

    expect(
      parseAdminInteraction(
        {
          type: "block_action",
          page: "jobs",
          action_id: "retry",
          block_id: "jobs",
          value: { job_id: "job_1" },
        },
        { pages }
      )
    ).toMatchObject({ action_id: "retry", value: { job_id: "job_1" } });

    expect(
      parseAdminInteraction(
        {
          type: "form_submit",
          page: "settings",
          action_id: "save_settings",
          values: { api_url: "https://api.example.com" },
        },
        { pages }
      )
    ).toMatchObject({ values: { api_url: "https://api.example.com" } });
  });

  test("rejects undeclared pages, unknown fields and oversize values", () => {
    expectBlockError(
      () => parseAdminInteraction({ type: "page_load", page: "missing" }, { pages }),
      /declared plugin page/
    );
    const withUnknownField: AdminInteractionInput & { script: string } = {
      type: "page_load",
      page: "jobs",
      script: "alert(1)",
    };
    expectBlockError(
      () => parseAdminInteraction(withUnknownField, { pages }),
      /unknown field/
    );
    expectBlockError(
      () =>
        parseAdminInteraction(
          {
            type: "block_action",
            page: "jobs",
            action_id: "retry",
            value: "x".repeat(40 * 1024),
          },
          { pages }
        ),
      /at most/
    );
    expectBlockError(
      () =>
        parseAdminInteraction(
          {
            type: "page_load",
            page: "jobs",
            query: { direction: "sideways" },
          },
          { pages }
        ),
      /asc or desc/
    );
  });
});

function button(actionId: string) {
  return {
    type: "button" as const,
    action_id: actionId,
    label: actionId,
  };
}

function link(page: string) {
  return {
    type: "link" as const,
    label: page,
    target: { kind: "plugin-page" as const, path: page },
  };
}


describe("admin interaction manifest", () => {
  test("accepts admin:interaction and no longer accepts admin:page", () => {
    const base = {
      schemaVersion: 1,
      id: "acme.console",
      name: "Acme Console",
      version: "1.0.0",
      runtime: "sandboxed",
      capabilities: ["admin:ui"],
      hooks: ["admin:interaction"],
    };
    expect(parsePluginManifest(base).hooks).toEqual(["admin:interaction"]);
    expect(() =>
      parsePluginManifest({ ...base, hooks: ["admin:page"] })
    ).toThrow(/unknown hook/);
  });
});
