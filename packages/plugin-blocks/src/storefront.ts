import {
  PluginBlockError,
  parseBlocks,
  type Block,
  type BlockParseOptions,
} from "./blocks";
import {
  parseSettingsSchema,
  type SettingField,
} from "./settings";
import {
  parseAdminPages,
  type AdminPageDefinition,
} from "./admin";

/**
 * Storefront slot contract. Slot names are host-owned; a plugin may only
 * contribute to these and the host controls placement and styling.
 */
export const PLUGIN_STOREFRONT_SLOTS = [
  "product.detail.below",
  "product.detail.sidebar",
  "cart.footer",
  "cart.empty",
  "checkout.beforeSubmit",
  "storefront.footer",
  "storefront.chat",
] as const;
export type PluginStorefrontSlot =
  (typeof PLUGIN_STOREFRONT_SLOTS)[number];

export interface StorefrontConfig {
  slots: Partial<Record<PluginStorefrontSlot, Block[]>>;
}

export interface AdminConfig {
  pages: AdminPageDefinition[];
  settings: SettingField[];
  blocks: Block[];
  orderPanel: Block[];
}

export interface PluginUiConfig {
  admin: AdminConfig;
  storefront: StorefrontConfig;
}

function fail(path: string, message: string): never {
  throw new PluginBlockError(`${path}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface StorefrontParseOptions {
  /** Hosts the manifest may frame or navigate to. */
  allowedHosts?: readonly string[];
  unlimitedHosts?: boolean;
  /** Literal loopback/private destination policy. */
  isHostDenied?: (hostname: string) => boolean;
}

/** Parses the `storefront` manifest section. */
export function parseStorefrontConfig(
  input: unknown,
  options?: StorefrontParseOptions
): StorefrontConfig {
  // Secure by default: external iframes need an explicit manifest host (or
  // unrestricted network) even when a caller forgets to pass a policy.
  const hostPolicy: StorefrontParseOptions = options ?? {
    allowedHosts: [],
  };
  if (input === undefined || input === null) {
    return { slots: {} };
  }
  if (!isRecord(input)) fail("storefront", "must be an object");
  for (const key of Object.keys(input)) {
    if (key !== "slots") {
      fail(`storefront.${key}`, "unknown field");
    }
  }
  const slotsInput = input.slots;
  if (slotsInput === undefined) return { slots: {} };
  if (!isRecord(slotsInput)) fail("storefront.slots", "must be an object");

  const slots: StorefrontConfig["slots"] = {};
  for (const [slot, blocks] of Object.entries(slotsInput)) {
    if (!(PLUGIN_STOREFRONT_SLOTS as readonly string[]).includes(slot)) {
      fail(`storefront.slots.${slot}`, "is not a host slot");
    }
    slots[slot as PluginStorefrontSlot] = parseBlocks(
      blocks,
      `storefront.slots.${slot}`,
      {
        allowForms: true,
        allowIframes: true,
        iframeHostPolicy: hostPolicy,
      }
    );
  }
  return { slots };
}

/** Parses the `admin` manifest section. */
export function parseAdminConfig(input: unknown): AdminConfig {
  if (input === undefined || input === null) {
    return { pages: [], settings: [], blocks: [], orderPanel: [] };
  }
  if (!isRecord(input)) fail("admin", "must be an object");
  for (const key of Object.keys(input)) {
    if (
      key !== "pages" &&
      key !== "settings" &&
      key !== "blocks" &&
      key !== "orderPanel"
    ) {
      fail(`admin.${key}`, "unknown field");
    }
  }
  return {
    pages: parseAdminPages(input.pages),
    settings:
      input.settings === undefined
        ? []
        : parseSettingsSchema(input.settings),
    blocks:
      input.blocks === undefined
        ? []
        : parseBlocks(input.blocks, "admin.blocks", {
            // The admin has no plugin form endpoint, and third-party frames
            // belong in storefront slots only.
            allowForms: false,
            allowIframes: false,
          }),
    orderPanel:
      input.orderPanel === undefined
        ? []
        : parseBlocks(input.orderPanel, "admin.orderPanel", {
            allowForms: false,
            allowIframes: false,
          }),
  };
}

/**
 * Parses both manifest UI sections. Callers should use this before
 * persisting a release or returning UI to a browser; invalid blocks fail the
 * whole manifest rather than silently disappearing.
 */
export function parsePluginUi(
  manifest: {
    admin?: unknown;
    storefront?: unknown;
  },
  options?: StorefrontParseOptions
): PluginUiConfig {
  return {
    admin: parseAdminConfig(manifest.admin),
    storefront: parseStorefrontConfig(manifest.storefront, options),
  };
}

export type { Block, BlockParseOptions, SettingField };
