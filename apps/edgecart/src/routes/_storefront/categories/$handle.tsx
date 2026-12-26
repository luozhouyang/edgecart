import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { StorefrontPageError } from "@/components/storefront/theme/page-error";
import { ThemeNotFound } from "@/components/storefront/theme/theme-not-found";
import { ThemePageDataProvider } from "@/lib/storefront/page-data";
import { getTaxonomyPageData } from "@/lib/storefront/page-data-functions";
import { taxonomyPageTitle } from "@/lib/storefront/page-data-select";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute, notFound, useLoaderData, useParams } from "@tanstack/react-router";

function CategoryPage() {
  const { handle } = useParams({ from: "/_storefront/categories/$handle" });
  const data = useLoaderData({ from: "/_storefront/categories/$handle" });
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.category;
  if (!data || !template) return null;

  return (
    <ThemePageDataProvider value={data}>
      <ThemeTemplate
        template={template}
        registry={registry}
        context={buildThemeContext(theme, storefront, "category", { handle })}
        renderSlot={createSlotRenderer()}
        assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
      />
    </ThemePageDataProvider>
  );
}

export const Route = createFileRoute("/_storefront/categories/$handle")({
  loader: async ({ params, context }) => {
    if (!context.storefront.config.publishableKey) return null;
    const data = await getTaxonomyPageData({
      data: {
        kind: "category",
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
          {
            title: taxonomyPageTitle(loaderData, "Category not found — Shop"),
          },
          {
            property: "og:title",
            content: taxonomyPageTitle(
              loaderData,
              "Category not found — Shop",
            ),
          },
          { property: "og:type", content: "website" },
          ...(loaderData.description
            ? [
                { name: "description", content: loaderData.description },
                {
                  property: "og:description",
                  content: loaderData.description,
                },
              ]
            : []),
        ]
      : [{ title: taxonomyPageTitle(loaderData, "Category not found — Shop") }],
  }),
  notFoundComponent: ThemeNotFound,
  errorComponent: StorefrontPageError,
  component: CategoryPage,
});
