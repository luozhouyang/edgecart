import { PublisherSection } from "@/components/admin/plugins/publisher-section";
import { ReleaseSection } from "@/components/admin/plugins/release-section";
import { UsageSection } from "@/components/admin/plugins/usage-section";
import { useCurrentStore } from "@/hooks/use-stores";
import { createFileRoute } from "@tanstack/react-router";

function PluginRegistryPage() {
  const { currentStore } = useCurrentStore();

  if (!currentStore) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage the plugin registry.
      </div>
    );
  }

  return (
    <div className="space-y-8 p-8">
      <div>
        <h1 className="text-2xl font-bold">Plugin registry</h1>
        <p className="text-sm text-muted-foreground">
          Publishers, release review, and monthly invocation usage for{" "}
          {currentStore.name}.
        </p>
        <a
          href="/admin/plugins"
          className="mt-2 inline-block text-sm underline underline-offset-4"
        >
          View installed plugins
        </a>
      </div>
      <PublisherSection />
      <ReleaseSection />
      <UsageSection />
    </div>
  );
}

export const Route = createFileRoute("/admin/plugin-registry")({
  head: () => ({ meta: [{ title: "Plugin Registry — EdgeCart" }] }),
  component: PluginRegistryPage,
});
