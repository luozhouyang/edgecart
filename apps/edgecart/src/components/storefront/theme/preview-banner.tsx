import type { StorefrontPreview } from "@/lib/storefront/bootstrap-types";

export function PreviewBanner({
  preview,
}: {
  preview: StorefrontPreview | null;
}) {
  if (!preview) return null;
  const draft = preview.status === "draft";
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-3 border-b bg-muted px-4 py-2 text-xs"
    >
      <span>
        {preview.status === "expired"
          ? "Preview expired. Showing the published theme."
          : preview.status === "unavailable"
            ? "Theme preview is unavailable while the theme engine is off."
            : draft
              ? "Previewing draft changes."
              : "Previewing the published theme."}
      </span>
      <a
        href="/api/storefront/theme-preview/exit"
        className="font-medium underline underline-offset-4"
      >
        Exit preview
      </a>
    </div>
  );
}
