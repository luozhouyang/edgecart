import { StorefrontProvider } from "@/components/storefront/storefront-provider";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/store")({
  head: () => ({ meta: [{ title: "Shop" }] }),
  component: StorefrontLayout,
});

function StorefrontLayout() {
  return (
    <StorefrontProvider>
      <StorefrontShell />
    </StorefrontProvider>
  );
}
