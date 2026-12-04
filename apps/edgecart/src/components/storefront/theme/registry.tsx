import { createThemeRegistry } from "@edgecart/theme-renderer";
import { AnnouncementBar } from "./sections/announcement-bar";
import { CartPage } from "./sections/cart-page";
import { CollectionProducts } from "./sections/collection-products";
import { Hero } from "./sections/hero";
import { NotFound } from "./sections/not-found";
import { PluginSlotSection } from "./sections/plugin-slot-section";
import { ProductCatalog } from "./sections/product-catalog";
import { ProductDetail } from "./sections/product-detail";
import { SiteFooter } from "./sections/site-footer";
import { SiteHeader } from "./sections/site-header";

export const baselineRegistry = createThemeRegistry([
  {
    type: "announcement-bar",
    name: "Announcement bar",
    allowedPageTypes: "*",
    component: AnnouncementBar,
  },
  {
    type: "site-header",
    name: "Header",
    allowedPageTypes: "*",
    component: SiteHeader,
  },
  {
    type: "site-footer",
    name: "Footer",
    allowedPageTypes: "*",
    component: SiteFooter,
  },
  {
    type: "plugin-slot",
    name: "Plugin slot",
    allowedPageTypes: "*",
    component: PluginSlotSection,
  },
  {
    type: "hero",
    name: "Hero",
    allowedPageTypes: ["index"],
    component: Hero,
  },
  {
    type: "product-catalog",
    name: "Product catalog",
    allowedPageTypes: ["index", "search"],
    component: ProductCatalog,
  },
  {
    type: "product-detail",
    name: "Product detail",
    allowedPageTypes: ["product"],
    component: ProductDetail,
  },
  {
    type: "collection-products",
    name: "Collection products",
    allowedPageTypes: ["collection", "category"],
    component: CollectionProducts,
  },
  {
    type: "cart-page",
    name: "Cart",
    allowedPageTypes: ["cart"],
    component: CartPage,
  },
  {
    type: "not-found",
    name: "Not found",
    allowedPageTypes: ["404"],
    component: NotFound,
  },
]);
