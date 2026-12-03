import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Single-store deployments expose the deployment store through settings, not
 * a store list. Keep the old path as a redirect for existing bookmarks.
 */
export const Route = createFileRoute("/admin/stores")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/settings/store" });
  },
});
