import { useStorefront } from "@/components/storefront/storefront-provider";
import { StorefrontPageError } from "@/components/storefront/theme/page-error";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { ThemeNotFound } from "@/components/storefront/theme/theme-not-found";
import { ThemePageDataProvider } from "@/lib/storefront/page-data";
import { productPageTitle } from "@/lib/storefront/page-data-select";
import { getProductPageData } from "@/lib/storefront/page-data-functions";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute, notFound } from "@tanstack/react-router";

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

function ProductDetailPage() {
  const { handle } = Route.useParams();
  const data = Route.useLoaderData();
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
