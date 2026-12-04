import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_storefront/")({
  head: () => ({ meta: [{ title: "Products" }] }),
  component: ProductListPage,
});

function ProductListPage() {
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.index;
  if (!template) return null;

  return (
    <ThemeTemplate
      template={template}
      registry={registry}
      context={buildThemeContext(theme, storefront, "index")}
      renderSlot={createSlotRenderer()}
      assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
    />
  );
}
