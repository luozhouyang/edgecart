import { AdminConsole } from "@/components/admin/plugin-admin/admin-console";
import {
  readPluginManifest,
  usePluginCatalog,
} from "@/hooks/use-plugins";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { parseAdminConfig, PluginBlockError } from "@edgecart/plugin-blocks";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Puzzle, Store } from "lucide-react";

interface ConsoleSearch {
  cursor?: string;
  sort?: string;
  direction?: "asc" | "desc";
}

function validateConsoleSearch(
  search: Record<string, unknown>
): ConsoleSearch {
  return {
    ...(typeof search.cursor === "string" ? { cursor: search.cursor } : {}),
    ...(typeof search.sort === "string" ? { sort: search.sort } : {}),
    ...(search.direction === "asc" || search.direction === "desc"
      ? { direction: search.direction }
      : {}),
  };
}

export const Route = createFileRoute("/admin/plugins_/$installId/$page")({
  validateSearch: validateConsoleSearch,
  head: () => ({ meta: [{ title: "Plugin console — EdgeCart" }] }),
  component: PluginConsoleRoute,
});

function PluginConsoleRoute() {
  const { installId, page } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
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
        <div className="h-16 w-72 animate-pulse rounded-xl bg-muted" />
        <div className="h-64 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {adminErrorMessage(error)}
        </div>
      </div>
    );
  }

  const installation = installations.find((entry) => entry.id === installId);
  if (!installation) {
    return <ConsoleMessage title="Plugin not installed" />;
  }

  const release = releases.find((entry) => entry.id === installation.release_id);
  if (!release) {
    return <ConsoleMessage title="Plugin release is unavailable" />;
  }
  if (release.yanked_at || release.review_status !== "approved") {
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
  if (!installation.granted_capabilities.includes("admin:ui")) {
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

function ConsoleMessage({
  title,
  detail,
}: {
  title: string;
  detail?: string;
}) {
  return (
    <div className="mx-auto max-w-3xl p-8">
      <Link
        to="/admin/plugins"
        className="text-xs text-muted-foreground underline-offset-4 hover:underline"
      >
        ← Back to plugins
      </Link>
      <div className="mt-4 flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-16 text-center">
        <Puzzle className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-lg font-semibold">{title}</h1>
        {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
}
