import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  useDeactivateTheme,
  type ThemeBuiltinSummary,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import { Loader2 } from "lucide-react";
import { useState } from "react";

export function BaselineThemeCard({
  builtin,
  activeInstallationId,
}: {
  builtin: ThemeBuiltinSummary | null;
  activeInstallationId: string | null;
}) {
  const name = builtin?.name ?? "EdgeCart Baseline";
  const id = builtin?.id ?? "edgecart.baseline";
  const version = builtin?.version ?? "—";
  const active = activeInstallationId === null;
  const { deactivateTheme, isDeactivating } = useDeactivateTheme();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function useBaseline() {
    if (!activeInstallationId || isDeactivating) {
      return;
    }
    setActionError(null);
    try {
      await deactivateTheme(activeInstallationId);
      setConfirmOpen(false);
    } catch (error) {
      setActionError(adminErrorMessage(error));
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex flex-wrap items-center gap-2">
              {name}
              {active && (
                <Badge
                  variant="outline"
                  className="h-auto gap-1 rounded-full border-emerald-600/30 bg-emerald-500/10 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
                >
                  Active
                </Badge>
              )}
            </CardTitle>
            <CardDescription>
              {id} · v{version} · Built-in
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant={active ? "outline" : "default"}
            disabled={active || isDeactivating}
            onClick={() => {
              setActionError(null);
              setConfirmOpen(true);
            }}
          >
            {active ? "In use" : "Use baseline"}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          The built-in EdgeCart theme is always available and is served
          whenever no installed theme is active.
        </p>

        {confirmOpen && !active && (
          <div className="rounded-md border border-amber-600/40 bg-amber-500/10 p-3 text-sm">
            <p>
              Switch the storefront to {name}? The active installed theme is
              deactivated.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={useBaseline}
                disabled={isDeactivating}
              >
                {isDeactivating && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Confirm switch
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmOpen(false)}
                disabled={isDeactivating}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {actionError && (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
