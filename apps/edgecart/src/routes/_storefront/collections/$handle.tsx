import { useStorefront } from "@/components/storefront/storefront-provider";
import { StorefrontPageError } from "@/components/storefront/theme/page-error";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { ThemeNotFound } from "@/components/storefront/theme/theme-not-found";
import { ThemePageDataProvider } from "@/lib/storefront/page-data";
import { taxonomyPageTitle } from "@/lib/storefront/page-data-select";
import { getTaxonomyPageData } from "@/lib/storefront/page-data-functions";
import { ThemeTemplate } from "@edgecart/theme-renderer";
import { createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/_storefront/collections/$handle")({
  loader: async ({ params, context }) => {
    if (!context.storefront.config.publishableKey) return null;
    const data = await getTaxonomyPageData({
      data: {
        kind: "collection",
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
            title: taxonomyPageTitle(loaderData, "Collection not found — Shop"),
          },
          {
            property: "og:title",
            content: taxonomyPageTitle(
              loaderData,
              "Collection not found — Shop"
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
      : [{ title: taxonomyPageTitle(loaderData, "Collection not found — Shop") }],
  }),
  notFoundComponent: ThemeNotFound,
  errorComponent: StorefrontPageError,
  component: CollectionPage,
});

function CollectionPage() {
  const { handle } = Route.useParams();
  const data = Route.useLoaderData();
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates.collection;
  if (!data || !template) return null;

  return (
    <ThemePageDataProvider value={data}>
      <ThemeTemplate
        template={template}
        registry={registry}
        context={buildThemeContext(theme, storefront, "collection", { handle })}
        renderSlot={createSlotRenderer()}
        assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
      />
    </ThemePageDataProvider>
  );
}
