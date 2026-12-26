import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { StorefrontPageError } from "@/components/storefront/theme/page-error";
import { ThemeNotFound } from "@/components/storefront/theme/theme-not-found";
import { ThemePageDataProvider } from "@/lib/storefront/page-data";
import { getProductPageData } from "@/lib/storefront/page-data-functions";
import { productPageTitle } from "@/lib/storefront/page-data-select";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute, notFound, useLoaderData, useParams } from "@tanstack/react-router";

function ProductDetailPage() {
  const { handle } = useParams({ from: "/_storefront/products/$handle" });
  const data = useLoaderData({ from: "/_storefront/products/$handle" });
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.product;
  if (!data || !template) return null;

  return (
    <ThemePageDataProvider value={data}>
      <ThemeTemplate
        template={template}
        registry={registry}
        context={buildThemeContext(theme, storefront, "product", { handle })}
        renderSlot={createSlotRenderer()}
        assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
      />
    </ThemePageDataProvider>
  );
}

export const Route = createFileRoute("/_storefront/products/$handle")({
  loader: async ({ params, context }) => {
    if (!context.storefront.config.publishableKey) return null;
    const data = await getProductPageData({
      data: {
        handle: params.handle,
        locale: context.storefront.locale,
        readContext: context.storefront.readContext ?? undefined,
      },
    });
    if (!data) throw notFound();
    return data;
  },
  head: ({ loaderData }) => ({
    meta: loaderData
      ? [
          { title: productPageTitle(loaderData) },
          {
            property: "og:title",
            content: productPageTitle(loaderData),
          },
          { property: "og:type", content: "product" },
          ...(loaderData.product.description
            ? [
                {
                  name: "description",
                  content: loaderData.product.description,
                },
                {
                  property: "og:description",
                  content: loaderData.product.description,
                },
              ]
            : []),
        ]
      : [{ title: productPageTitle(loaderData) }],
  }),
  notFoundComponent: ThemeNotFound,
  errorComponent: StorefrontPageError,
  component: ProductDetailPage,
});
