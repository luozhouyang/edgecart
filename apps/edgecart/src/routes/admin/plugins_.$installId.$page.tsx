import { ConsoleMessage } from "@/components/admin/plugins/console-message";
import { AdminConsole } from "@/components/admin/plugin-admin/admin-console";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import {
  readPluginManifest,
  usePluginCatalog,
} from "@/hooks/use-plugins";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { parseAdminConfig, PluginBlockError } from "@edgecart/plugin-blocks";
import {
  createFileRoute,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { Store } from "lucide-react";

export interface ConsoleSearch {
  cursor?: string;
  sort?: string;
  direction?: "asc" | "desc";
}
function PluginConsoleRoute() {
  const { installId, page } = useParams({ strict: false }) as {
    installId: string;
    page: string;
  };
  const search = useSearch({ strict: false }) as ConsoleSearch;
  const navigate = useNavigate({
    from: "/admin/plugins/$installId/$page",
  });
  const { currentStore } = useCurrentStore();
  const { releases, installations, error, isLoading } = usePluginCatalog();

  if (!currentStore) {
    return (
      <div className="flex flex-col items-center gap-2 p-16 text-muted-foreground">
        <Store className="h-8 w-8" aria-hidden="true" />
        <p className="text-sm">Select a store to open a plugin console.</p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-8">
        <Skeleton className="h-16 w-72 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <Alert variant="destructive">{adminErrorMessage(error)}</Alert>
      </div>
    );
  }

  const installation = installations.find((entry) => entry.id === installId);
  if (!installation) {
    return <ConsoleMessage title="Plugin not installed" />;
  }

  const release = releases.find((entry) => entry.id === installation.releaseId);
  if (!release) {
    return <ConsoleMessage title="Plugin release is unavailable" />;
  }
  if (
    release.yankedAt ||
    release.marketplaceRevokedAt ||
    release.reviewStatus !== "approved"
  ) {
    return <ConsoleMessage title="This plugin release is no longer available" />;
  }

  const manifest = readPluginManifest(release);
  if (!manifest) {
    return <ConsoleMessage title="This plugin has an invalid manifest" />;
  }

  let pages;
  try {
    pages = parseAdminConfig(manifest.admin).pages;
  } catch (configError) {
    return (
      <ConsoleMessage
        title="This plugin's admin configuration is invalid"
        detail={
          configError instanceof PluginBlockError
            ? configError.message
            : undefined
        }
      />
    );
  }

  if (pages.length === 0) {
    return <ConsoleMessage title="This plugin does not provide an admin console" />;
  }
  if (!installation.grantedCapabilities.includes("admin:ui")) {
    return <ConsoleMessage title="The admin UI capability was not granted" />;
  }
  if (installation.status !== "active") {
    return (
      <ConsoleMessage title="Enable the plugin to use its console" />
    );
  }
  const pageDefinition = pages.find((entry) => entry.path === page);
  if (!pageDefinition) {
    return <ConsoleMessage title="Plugin page not found" />;
  }

  const query = {
    ...(search.cursor ? { cursor: search.cursor } : {}),
    ...(search.sort ? { sort: search.sort } : {}),
    ...(search.direction ? { direction: search.direction } : {}),
  };

  return (
    <AdminConsole
      installation={installation}
      release={release}
      manifest={manifest}
      pages={pages}
      page={page}
      query={Object.keys(query).length > 0 ? query : undefined}
      onQueryChange={(next) => {
        void navigate({
          search: {
            ...(next.cursor ? { cursor: next.cursor } : {}),
            ...(next.sort ? { sort: next.sort } : {}),
            ...(next.direction ? { direction: next.direction } : {}),
          },
        });
      }}
    />
  );
}

export const Route = createFileRoute("/admin/plugins_/$installId/$page")({
  validateSearch: (search): ConsoleSearch => ({
    ...(typeof search.cursor === "string" ? { cursor: search.cursor } : {}),
    ...(typeof search.sort === "string" ? { sort: search.sort } : {}),
    ...(search.direction === "asc" || search.direction === "desc"
      ? { direction: search.direction }
      : {}),
  }),
  head: () => ({ meta: [{ title: "Plugin console — EdgeCart" }] }),
  component: PluginConsoleRoute,
});
