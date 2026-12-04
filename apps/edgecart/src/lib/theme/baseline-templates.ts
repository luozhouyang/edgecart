import type { ThemeTemplate, ThemeTemplateKey } from "@edgecart/theme-sdk";

export { baselineTheme } from "./baseline-manifest";

export const baselineTemplates: Record<ThemeTemplateKey, ThemeTemplate> = {
  layout: {
    key: "layout",
    sections: [
      {
        id: "announcement",
        type: "announcement-bar",
        zone: "header",
        settings: { text: "Free shipping over $50" },
      },
      {
        id: "header",
        type: "site-header",
        zone: "header",
        settings: { sticky: true },
      },
      {
        id: "footer",
        type: "site-footer",
        zone: "footer",
        settings: {},
      },
      {
        id: "footer-slot",
        type: "plugin-slot",
        zone: "footer",
        settings: { slot: "storefront.footer" },
      },
    ],
  },
  index: {
    key: "index",
    sections: [
      {
        id: "hero",
        type: "hero",
        settings: {
          heading: "New arrivals",
          subheading: "Fresh picks for the week.",
        },
      },
      { id: "catalog", type: "product-catalog", settings: { pageSize: 24 } },
      {
        id: "slot",
        type: "plugin-slot",
        settings: { slot: "theme.home.after" },
      },
    ],
  },
  product: {
    key: "product",
    sections: [
      { id: "detail", type: "product-detail", settings: {} },
      {
        id: "slot",
        type: "plugin-slot",
        settings: { slot: "product.detail.below" },
      },
    ],
  },
  collection: {
    key: "collection",
    sections: [
      { id: "collection", type: "collection-products", settings: {} },
    ],
  },
  category: {
    key: "category",
    sections: [
      { id: "category", type: "collection-products", settings: {} },
    ],
  },
  cart: {
    key: "cart",
    sections: [
      { id: "cart", type: "cart-page", settings: {} },
      { id: "slot", type: "plugin-slot", settings: { slot: "cart.footer" } },
    ],
  },
  search: {
    key: "search",
    sections: [
      { id: "catalog", type: "product-catalog", settings: { pageSize: 24 } },
    ],
  },
  "404": {
    key: "404",
    sections: [{ id: "notfound", type: "not-found", settings: {} }],
  },
  account: { key: "account", sections: [] },
  order: { key: "order", sections: [] },
};

export const baselineSettings: Record<string, unknown> = {
  "colors.background": "#ffffff",
  "colors.foreground": "#111827",
  "colors.primary": "#111827",
  "layout.width": "wide",
};
