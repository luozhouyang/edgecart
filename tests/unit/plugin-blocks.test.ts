import { describe, expect, test } from "vitest";

import {
  MAX_BLOCKS,
  MAX_BLOCK_BYTES,
  MAX_BLOCK_TEXT,
  MAX_SETTINGS_BYTES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  REDACTED_SETTING_VALUE,
  PluginBlockError,
  isSafeBlockUrl,
  mergeSecretSettingUpdates,
  parseAdminConfig,
  parseBlocks,
  parseSettingsSchema,
  parseStorefrontConfig,
  redactSettingsValues,
  settingsForPlugin,
  validateSettingsValues,
} from "../../packages/plugin-blocks/src/index.ts";
import type { PluginAdminManifest, PluginAdminSettingDefinition, PluginBlockDefinition, PluginSettingsValue } from "../../packages/plugin-sdk/src/index.ts";
import type { PluginSettings } from "@edgecart/contract";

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

const formBlock = {
  type: "form",
  formId: "contact",
  title: "Contact",
  fields: [
    { name: "email", label: "Email", type: "email", required: true },
    {
      name: "topic",
      label: "Topic",
      type: "select",
      options: [{ label: "Sales", value: "sales" }],
    },
  ],
};

const iframeBlock = {
  type: "iframe",
  src: "https://plugins.example.com/widget",
  title: "Plugin widget",
  height: 300,
};

describe("parseBlocks", () => {
  test("accepts every supported admin block and preserves field values", () => {
    const blocks = parseBlocks([
      { type: "heading", text: "Overview", level: 1 },
      { type: "text", text: "First line\nSecond line" },
      {
        type: "callout",
        title: "Heads up",
        text: "A warning",
        tone: "warning",
      },
      { type: "stat", label: "Orders", value: "42", hint: "Today" },
      { type: "divider" },
      {
        type: "table",
        caption: "Latest orders",
        columns: [
          { key: "number", label: "Number" },
          { key: "total", label: "Total" },
        ],
        rows: [
          { number: "#1001", total: 2500 },
          { number: "#1002", total: 900 },
        ],
      },
      {
        type: "link",
        label: "Documentation",
        href: "https://example.com/docs",
        variant: "primary",
      },
    ]);

    expect(blocks).toHaveLength(7);
    expect(blocks[0]).toMatchObject({ type: "heading", level: 1 });
    expect(blocks[3]).toMatchObject({ type: "stat", value: "42" });
    expect(blocks[5]).toMatchObject({
      type: "table",
      rows: [
        { number: "#1001", total: 2500 },
        { number: "#1002", total: 900 },
      ],
    });
  });

  test("rejects unknown block types and unknown fields", () => {
    expectBlockError(
      () => parseBlocks([{ type: "video", src: "https://example.com/a.mp4" }]),
      /not a supported block type/
    );
    // `html` is not a block field; a non-fresh JSON object reaches the runtime
    // validator so the test exercises the parser rather than the type.
    const withUnknownField: PluginBlockDefinition & { html: string } = {
      type: "heading",
      text: "Hi",
      html: "<b>Hi</b>",
    };
    expectBlockError(
      () => parseBlocks([withUnknownField]),
      /unknown field/
    );
    expectBlockError(
      () => parseBlocks([{ type: "callout", text: "Hi", tone: "info-ish" }]),
      /not a supported tone/
    );
  });

  test("rejects oversized text", () => {
    expectBlockError(
      () =>
        parseBlocks([
          { type: "text", text: "a".repeat(MAX_BLOCK_TEXT + 1) },
        ]),
      /at most 4000 characters/
    );
    expectBlockError(
      () => parseBlocks([{ type: "callout", text: "" }]),
      /must not be empty/
    );
  });

  test("rejects unsafe URL schemes for links", () => {
    for (const href of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://example.com/insecure",
      "ftp://example.com/file",
      "//protocol-relative.example.com",
      "/\\windows-path",
    ]) {
      expectBlockError(
        () => parseBlocks([{ type: "link", label: "Bad", href }]),
        /must be a relative path or an HTTPS URL/
      );
    }

    expect(isSafeBlockUrl("https://example.com")).toBe(true);
    expect(isSafeBlockUrl("/admin/plugins")).toBe(true);
    expect(isSafeBlockUrl("javascript:alert(1)")).toBe(false);
  });

  test("allows forms and iframes only when the host opts in", () => {
    expectBlockError(
      () => parseBlocks([formBlock]),
      /forms are not allowed in this slot/
    );
    expectBlockError(
      () => parseBlocks([iframeBlock]),
      /iframes are not allowed in this slot/
    );

    const allowed = parseBlocks([formBlock, iframeBlock], "blocks", {
      allowForms: true,
      allowIframes: true,
    });
    expect(allowed.map((block) => block.type)).toEqual(["form", "iframe"]);
  });

  test("rejects malformed tables", () => {
    expectBlockError(
      () =>
        parseBlocks([
          {
            type: "table",
            columns: [
              { key: "name", label: "Name" },
              { key: "name", label: "Again" },
            ],
          },
        ]),
      /keys must be unique/
    );

    expectBlockError(
      () =>
        parseBlocks([
          {
            type: "table",
            columns: [{ key: "name", label: "Name" }],
            rows: [{ other: "x" }],
          },
        ]),
      /is not a declared column/
    );

    expectBlockError(
      () =>
        parseBlocks([
          {
            type: "table",
            columns: [{ key: "total", label: "Total" }],
            rows: [{ total: Number.POSITIVE_INFINITY }],
          },
        ]),
      /must be finite/
    );

    expectBlockError(
      () =>
        parseBlocks([
          {
            type: "table",
            columns: [{ key: "value", label: "Value" }],
            rows: [{ value: "x".repeat(501) }],
          },
        ]),
      /must be a short string or number/
    );

    expectBlockError(
      () =>
        parseBlocks([
          {
            type: "table",
            columns: Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => ({
              key: `c${i}`,
              label: `C${i}`,
            })),
          },
        ]),
      /at most 10 columns/
    );

    expectBlockError(
      () =>
        parseBlocks([
          {
            type: "table",
            columns: [{ key: "value", label: "Value" }],
            rows: Array.from({ length: MAX_TABLE_ROWS + 1 }, () => ({
              value: "x",
            })),
          },
        ]),
      /at most 50 rows/
    );
  });

  test("enforces block count and byte limits", () => {
    expectBlockError(
      () =>
        parseBlocks(
          Array.from({ length: MAX_BLOCKS + 1 }, () => ({ type: "divider" }))
        ),
      /at most 50 blocks/
    );

    const oversized = Array.from({ length: MAX_BLOCKS }, () => ({
      type: "text",
      text: "a".repeat(MAX_BLOCK_TEXT),
    }));
    expectBlockError(
      () => parseBlocks(oversized),
      new RegExp(`at most ${MAX_BLOCK_BYTES} bytes`)
    );
  });
});

describe("admin and storefront config slots", () => {
  test("admin config accepts settings and read-only blocks but no forms or iframes", () => {
    const config = parseAdminConfig({
      settings: [
        { name: "api_key", label: "API key", type: "secret", required: true },
      ],
      blocks: [{ type: "text", text: "Plugin status" }],
      orderPanel: [{ type: "stat", label: "Points", value: "12" }],
    });

    expect(config.settings).toHaveLength(1);
    expect(config.blocks).toHaveLength(1);
    expect(config.orderPanel).toHaveLength(1);

    expectBlockError(
      () => parseAdminConfig({ blocks: [formBlock] }),
      /forms are not allowed in this slot/
    );
    expectBlockError(
      () => parseAdminConfig({ blocks: [iframeBlock] }),
      /iframes are not allowed in this slot/
    );
    expectBlockError(
      () => parseAdminConfig({ orderPanel: [formBlock] }),
      /forms are not allowed in this slot/
    );
    expectBlockError(
      () => parseAdminConfig({ orderPanel: [iframeBlock] }),
      /iframes are not allowed in this slot/
    );
    const withUnknownField: PluginAdminManifest & {
      widget: PluginBlockDefinition[];
    } = {
      widget: [],
    };
    expectBlockError(
      () => parseAdminConfig(withUnknownField),
      /unknown field/
    );
  });

  test("storefront slots allow forms and iframes", () => {
    const config = parseStorefrontConfig(
      {
        slots: {
          "cart.footer": [formBlock, iframeBlock],
        },
      },
      { allowedHosts: ["plugins.example.com"] }
    );

    expect(config.slots["cart.footer"]).toHaveLength(2);
    expect(config.slots["cart.footer"]?.[0]?.type).toBe("form");
    expect(config.slots["cart.footer"]?.[1]?.type).toBe("iframe");

    expectBlockError(
      () => parseStorefrontConfig({ slots: { "admin.header": [] } }),
      /is not a host slot/
    );
    expect(parseStorefrontConfig(undefined)).toEqual({ slots: {} });
  });
});

describe("parseSettingsSchema", () => {
  test("accepts all supported setting types", () => {
    const schema = parseSettingsSchema([
      {
        name: "api_key",
        label: "API key",
        type: "secret",
        required: true,
        description: "Shown to the plugin only.",
        placeholder: "sk_...",
      },
      {
        name: "region",
        label: "Region",
        type: "select",
        options: [
          { label: "United States", value: "us" },
          { label: "Europe", value: "eu" },
        ],
        default: "us",
      },
      {
        name: "threshold",
        label: "Threshold",
        type: "number",
        min: 0,
        max: 100,
        default: 10,
      },
      { name: "enabled", label: "Enabled", type: "boolean", default: true },
      { name: "greeting", label: "Greeting", type: "string", default: "Hi" },
    ]);

    expect(schema).toHaveLength(5);
    expect(schema[1]?.options).toHaveLength(2);
    expect(schema[2]).toMatchObject({ min: 0, max: 100, default: 10 });
    expect(schema[3]?.default).toBe(true);
  });

  test("rejects malformed schemas", () => {
    const withUnknownField: PluginAdminSettingDefinition & { html: string } = {
      name: "x",
      label: "X",
      type: "string",
      html: "<b>x</b>",
    };
    expectBlockError(
      () => parseSettingsSchema([withUnknownField]),
      /unknown field/
    );
    expectBlockError(
      () => parseSettingsSchema([{ name: "x", label: "X", type: "url" }]),
      /not a supported setting type/
    );
    expectBlockError(
      () => parseSettingsSchema([{ name: "x", label: "X", type: "select" }]),
      /select settings need at least one option/
    );
    expectBlockError(
      () =>
        parseSettingsSchema([
          {
            name: "x",
            label: "X",
            type: "string",
            options: [{ label: "A", value: "a" }],
          },
        ]),
      /only select settings may declare options/
    );
    expectBlockError(
      () =>
        parseSettingsSchema([
          { name: "x", label: "X", type: "string", min: 1 },
        ]),
      /min\/max are only valid for number settings/
    );
    expectBlockError(
      () =>
        parseSettingsSchema([
          { name: "x", label: "X", type: "number", min: 10, max: 1 },
        ]),
      /min must not exceed max/
    );
    expectBlockError(
      () =>
        parseSettingsSchema([
          { name: "x", label: "X", type: "string" },
          { name: "x", label: "Again", type: "string" },
        ]),
      /names must be unique/
    );
    expectBlockError(
      () =>
        parseSettingsSchema([
          { name: "x", label: "X", type: "boolean", default: "yes" },
        ]),
      /default: must be a boolean/
    );
    expectBlockError(
      () =>
        parseSettingsSchema([
          { name: "x", label: "X", type: "number", default: "5" },
        ]),
      /default: must be a finite number/
    );
    expectBlockError(
      () =>
        parseSettingsSchema([
          { name: "x", label: "X", type: "string", default: 5 },
        ]),
      /default: must be a string/
    );
  });
});

describe("validateSettingsValues", () => {
  const schema = parseSettingsSchema([
    { name: "name", label: "Name", type: "string", required: true },
    { name: "count", label: "Count", type: "number", min: 1, max: 10 },
    { name: "enabled", label: "Enabled", type: "boolean" },
    {
      name: "mode",
      label: "Mode",
      type: "select",
      options: [
        { label: "Fast", value: "fast" },
        { label: "Safe", value: "safe" },
      ],
    },
    { name: "token", label: "Token", type: "secret" },
  ]);

  test("accepts valid values and rejects unknown keys", () => {
    expect(
      validateSettingsValues(schema, {
        name: "Acme",
        count: 3,
        enabled: true,
        mode: "fast",
        token: "secret-value",
      })
    ).toEqual({
      name: "Acme",
      count: 3,
      enabled: true,
      mode: "fast",
      token: "secret-value",
    });

    expectBlockError(
      () => validateSettingsValues(schema, { name: "Acme", extra: true }),
      /is not a declared setting/
    );
  });

  test("rejects wrong value types and missing required values", () => {
    expectBlockError(
      () => validateSettingsValues(schema, {}),
      /settings\.name: is required/
    );
    expectBlockError(
      () => validateSettingsValues(schema, { name: "Acme", count: "3" }),
      /settings\.count: must be a finite number/
    );
    expectBlockError(
      () =>
        validateSettingsValues(schema, { name: "Acme", enabled: "true" }),
      /settings\.enabled: must be a boolean/
    );
    expectBlockError(
      () => validateSettingsValues(schema, { name: 5 }),
      /settings\.name: must be a string/
    );
    expectBlockError(
      () => validateSettingsValues(schema, { name: "Acme", mode: "turbo" }),
      /settings\.mode: is not an allowed option/
    );
    expectBlockError(
      () => validateSettingsValues(schema, { name: "x".repeat(4_001) }),
      /settings\.name: must be at most 4000 characters/
    );
  });

  test("enforces number bounds", () => {
    expectBlockError(
      () => validateSettingsValues(schema, { name: "Acme", count: 0 }),
      /settings\.count: must be at least 1/
    );
    expectBlockError(
      () => validateSettingsValues(schema, { name: "Acme", count: 11 }),
      /settings\.count: must be at most 10/
    );
    expect(
      validateSettingsValues(schema, { name: "Acme", count: 10 }).count
    ).toBe(10);
  });

  test("applies defaults and omits absent optional values", () => {
    const defaults = parseSettingsSchema([
      { name: "enabled", label: "Enabled", type: "boolean", default: true },
      { name: "count", label: "Count", type: "number", default: 5 },
      { name: "mode", label: "Mode", type: "string", default: "auto" },
      { name: "optional", label: "Optional", type: "string" },
    ]);

    expect(validateSettingsValues(defaults, {})).toEqual({
      enabled: true,
      count: 5,
      mode: "auto",
    });
  });

  test("requires an object and enforces the byte limit", () => {
    // Settings arrive as untrusted JSON at the host boundary; the runtime
    // validator, not the type, rejects non-objects.
    const asSettings = (
      value: PluginSettings | PluginSettingsValue
    ): PluginSettings => value as PluginSettings;

    expectBlockError(
      () => validateSettingsValues([], asSettings(null)),
      /settings: must be an object/
    );
    expectBlockError(
      () => validateSettingsValues([], asSettings([])),
      /settings: must be an object/
    );
    expectBlockError(
      () =>
        validateSettingsValues([], {
          blob: "x".repeat(MAX_SETTINGS_BYTES),
        }),
      new RegExp(`at most ${MAX_SETTINGS_BYTES} bytes`)
    );

    // With no schema, any small JSON object round-trips unchanged.
    const value = { custom: { nested: ["ok", 1, true] } };
    expect(validateSettingsValues([], value)).toEqual(value);
  });
});

describe("write-only secret settings", () => {
  const schema = parseSettingsSchema([
    { name: "api_key", label: "API key", type: "secret", required: true },
    { name: "mode", label: "Mode", type: "string" },
  ]);

  test("redacts secrets in responses and strips them from plugin config", () => {
    const stored = { api_key: "sk_live_secret", mode: "live" };
    expect(redactSettingsValues(schema, stored)).toEqual({
      api_key: REDACTED_SETTING_VALUE,
      mode: "live",
    });
    expect(settingsForPlugin(schema, stored)).toEqual({ mode: "live" });
  });

  test("keeps omitted or sentinel secrets and replaces explicit values", () => {
    const stored = { api_key: "sk_live_secret", mode: "live" };

    expect(
      mergeSecretSettingUpdates(schema, { mode: "test" }, stored)
    ).toEqual({ mode: "test", api_key: "sk_live_secret" });

    expect(
      mergeSecretSettingUpdates(
        schema,
        { api_key: REDACTED_SETTING_VALUE, mode: "live" },
        stored
      )
    ).toEqual(stored);

    expect(
      mergeSecretSettingUpdates(
        schema,
        { api_key: "sk_live_rotated", mode: "live" },
        stored
      )
    ).toEqual({ api_key: "sk_live_rotated", mode: "live" });

    expect(
      mergeSecretSettingUpdates(schema, { api_key: "", mode: "live" }, stored)
    ).toEqual({ api_key: "", mode: "live" });
  });

  test("uses a name heuristic when the manifest has no schema", () => {
    const stored = { api_key: "abc", token: "def", region: "eu" };
    expect(redactSettingsValues([], stored)).toEqual({
      api_key: REDACTED_SETTING_VALUE,
      token: REDACTED_SETTING_VALUE,
      region: "eu",
    });
    expect(settingsForPlugin([], stored)).toEqual({ region: "eu" });
    expect(
      mergeSecretSettingUpdates(
        [],
        { api_key: REDACTED_SETTING_VALUE, token: "new", region: "us" },
        stored
      )
    ).toEqual({ api_key: "abc", token: "new", region: "us" });
  });
});
