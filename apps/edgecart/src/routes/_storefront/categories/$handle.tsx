import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_storefront/categories/$handle")({
  head: () => ({ meta: [{ title: "Category" }] }),
  component: CategoryPage,
});

function CategoryPage() {
  const { handle } = Route.useParams();
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.category;
  if (!template) return null;

  return (
    <ThemeTemplate
      template={template}
      registry={registry}
      context={buildThemeContext(theme, storefront, "category", { handle })}
      renderSlot={createSlotRenderer()}
      assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
    />
  );
}
