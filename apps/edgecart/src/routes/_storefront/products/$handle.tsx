import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_storefront/products/$handle")({
  head: ({ params }) => ({
    meta: [{ title: `${params.handle} — Shop` }],
  }),
  component: ProductDetailPage,
});

function ProductDetailPage() {
  const { handle } = Route.useParams();
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.product;
  if (!template) return null;

  return (
    <ThemeTemplate
      template={template}
      registry={registry}
      context={buildThemeContext(theme, storefront, "product", { handle })}
      renderSlot={createSlotRenderer()}
      assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
    />
  );
}
