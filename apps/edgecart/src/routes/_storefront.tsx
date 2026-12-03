import { PluginChat, PluginSlot } from "@/components/storefront/plugin-slot";
import { StorefrontProvider } from "@/components/storefront/storefront-provider";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_storefront")({
  head: () => ({ meta: [{ title: "Shop" }] }),
  component: StorefrontLayout,
});

function StorefrontLayout() {
  return (
    <StorefrontProvider>
      <StorefrontShell />
      <PluginSlot
        slot="storefront.footer"
        className="mx-auto w-full max-w-6xl space-y-4 px-4 py-6"
      />
      <PluginChat />
    </StorefrontProvider>
  );
}
