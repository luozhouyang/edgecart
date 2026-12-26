import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  useDeactivateTheme,
  useUninstallTheme,
  type ThemeInstallation,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useState } from "react";

export function ThemeDangerZone({
  installation,
  active,
}: {
  installation: ThemeInstallation;
  active: boolean;
}) {
  const navigate = useNavigate();
  const { deactivateTheme, isDeactivating } = useDeactivateTheme();
  const { uninstallTheme, isUninstalling } = useUninstallTheme();
  const [confirm, setConfirm] = useState<"deactivate" | "uninstall" | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const busy = isDeactivating || isUninstalling;

  async function runDeactivate() {
    if (busy) {
      return;
    }
    setError(null);
    try {
      await deactivateTheme(installation.id);
      setConfirm(null);
    } catch (deactivateError) {
      setError(adminErrorMessage(deactivateError));
    }
  }

  async function runUninstall() {
    if (busy) {
      return;
    }
    setError(null);
    try {
      await uninstallTheme(installation.id);
      await navigate({ to: "/admin/themes" });
    } catch (uninstallError) {
      setError(adminErrorMessage(uninstallError));
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap gap-2">
          {active && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setError(null);
                setConfirm("deactivate");
              }}
              disabled={busy}
            >
              Deactivate
            </Button>
          )}
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              setError(null);
              setConfirm("uninstall");
            }}
            disabled={busy}
          >
            Uninstall
          </Button>
        </div>

        {confirm === "deactivate" && (
          <div className="rounded-md border border-amber-600/40 bg-amber-500/10 p-3 text-sm">
            <p>
              Deactivate this theme? The storefront falls back to the built-in
              theme.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={runDeactivate}
                disabled={isDeactivating}
              >
                {isDeactivating && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Confirm deactivate
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirm(null)}
                disabled={isDeactivating}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {confirm === "uninstall" && (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            <p>
              Uninstall this theme? Its settings and install record are removed.
              This cannot be undone.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={runUninstall}
                disabled={isUninstalling}
              >
                {isUninstalling && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Confirm uninstall
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirm(null)}
                disabled={isUninstalling}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <Link
          to="/admin/themes"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          Back to themes
        </Link>
      </CardContent>
    </Card>
  );
}
