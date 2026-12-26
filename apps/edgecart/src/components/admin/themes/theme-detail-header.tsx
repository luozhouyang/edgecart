import { Button } from "@/components/ui/button";
import { usePreviewTheme, type ThemeInstallation } from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import { openPreviewPopup } from "@/lib/theme/admin-ui";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Loader2 } from "lucide-react";
import { useState } from "react";

export function BackLink() {
  return (
    <Link
      to="/admin/themes"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      Back to themes
    </Link>
  );
}

export function PreviewButton({ installation }: { installation: ThemeInstallation }) {
  const { previewTheme, isPreviewing } = usePreviewTheme();
  const [error, setError] = useState<string | null>(null);
  // Empty stored drafts must not show a phantom "Preview draft" button.
  const hasDraft =
    Object.keys(installation.draftSettings ?? {}).length > 0 ||
    Object.keys(installation.draftTemplateOverrides ?? {}).length > 0;

  async function open(mode: "published" | "draft") {
    if (isPreviewing) return;
    setError(null);
    const popup = openPreviewPopup();
    if (!popup) {
      setError("The preview window was blocked by the browser.");
      return;
    }
    try {
      const result = await previewTheme({
        installationId: installation.id,
        mode,
      });
      popup.location.href = result.url;
    } catch (previewError) {
      popup.close();
      setError(adminErrorMessage(previewError));
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => open("published")}
          disabled={isPreviewing}
        >
          {isPreviewing && (
            <Loader2 className="animate-spin" aria-hidden="true" />
          )}
          Preview
        </Button>
        {hasDraft && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => open("draft")}
            disabled={isPreviewing}
          >
            Preview draft
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
