import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { StorefrontPageError } from "@/components/storefront/theme/page-error";
import { ThemePageDataProvider } from "@/lib/storefront/page-data";
import { getIndexPageData } from "@/lib/storefront/page-data-functions";
import {
  indexHeadMeta,
  shouldLoadStorefrontPageData,
} from "@/lib/storefront/page-data-select";
import { readSectionPageSize } from "@/lib/theme/page-size";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute, useLoaderData } from "@tanstack/react-router";

function ProductListPage() {
  const data = useLoaderData({ from: "/_storefront/" });
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.index;
  if (!data || !template) return null;

  return (
    <ThemePageDataProvider value={data}>
      <ThemeTemplate
        template={template}
        registry={registry}
        context={buildThemeContext(theme, storefront, "index")}
        renderSlot={createSlotRenderer()}
        assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
      />
    </ThemePageDataProvider>
  );
}

export const Route = createFileRoute("/_storefront/")({
  loader: ({ context }) => {
    if (!shouldLoadStorefrontPageData(context.storefront.config)) return null;
    return getIndexPageData({
      data: {
        limit: readSectionPageSize(
          context.storefront.theme,
          "index",
          "product-catalog",
        ),
        locale: context.storefront.locale,
        readContext: context.storefront.readContext ?? undefined,
      },
    });
  },
  head: ({ loaderData }) => ({
    meta: indexHeadMeta(loaderData ?? null),
  }),
  errorComponent: StorefrontPageError,
  component: ProductListPage,
});
