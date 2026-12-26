import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute } from "@tanstack/react-router";

function CartPage() {
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.cart;
  if (!template) return null;

  return (
    <ThemeTemplate
      template={template}
      registry={registry}
      context={buildThemeContext(theme, storefront, "cart")}
      renderSlot={createSlotRenderer()}
      assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
    />
  );
}

export const Route = createFileRoute("/_storefront/cart")({
  head: () => ({ meta: [{ title: "Cart" }] }),
  component: CartPage,
});
