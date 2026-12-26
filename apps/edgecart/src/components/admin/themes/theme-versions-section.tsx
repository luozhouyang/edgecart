import { SelectField } from "@/components/common/select-field";
import { formatDate } from "@/components/admin/themes/theme-format";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useRollbackTheme,
  useUpgradeTheme,
  type ThemeInstallation,
  type ThemeRelease,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import { Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";

export function ThemeVersionsSection({
  installation,
  releases,
}: {
  installation: ThemeInstallation;
  releases: ThemeRelease[];
}) {
  const sameTheme = releases.filter(
    (release) => release.themeId === installation.themeId
  );
  const current =
    sameTheme.find((release) => release.id === installation.releaseId) ?? null;
  const upgradeOptions = sameTheme.filter(
    (release) =>
      release.id !== installation.releaseId &&
      !release.yankedAt &&
      release.reviewStatus === "approved"
  );
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const { upgradeTheme, isUpgrading } = useUpgradeTheme();
  const { rollbackTheme, isRollingBack } = useRollbackTheme();
  const selectId = useId();

  useEffect(() => {
    setSelected("");
  }, [installation.releaseId]);

  async function onUpgrade() {
    if (!selected || isUpgrading) {
      return;
    }
    setError(null);
    setMessage(null);
    try {
      await upgradeTheme({
        installationId: installation.id,
        releaseId: selected,
      });
      setMessage("Upgrade applied. The storefront is updated.");
    } catch (upgradeError) {
      setError(adminErrorMessage(upgradeError));
    }
  }

  async function onRollback() {
    if (isRollingBack) {
      return;
    }
    setError(null);
    setMessage(null);
    try {
      await rollbackTheme(installation.id);
      setMessage("Rolled back to the previous release.");
    } catch (rollbackError) {
      setError(adminErrorMessage(rollbackError));
    }
  }

  return (
    <Card>
      <CardContent className="space-y-5 pt-4">
        <div className="rounded-md border p-3">
          <p className="text-sm font-medium">Current release</p>
          <p className="text-xs text-muted-foreground">
            v{installation.version} · {installation.releaseId}
          </p>
          <p className="mt-1 font-mono text-xs break-all text-muted-foreground">
            {installation.trustHash}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Published {formatDate(current?.publishedAt)}
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor={selectId}>Upgrade to release</Label>
            <SelectField
              id={selectId}
              value={selected}
              onValueChange={(next) => setSelected(next)}
              options={[
                {
                  value: "",
                  label:
                    upgradeOptions.length === 0
                      ? "No other approved releases"
                      : "Select a release…",
                  disabled: true,
                },
                ...upgradeOptions.map((release) => ({
                  value: release.id,
                  label: `v${release.version}`,
                })),
              ]}
              placeholder={
                upgradeOptions.length === 0
                  ? "No other approved releases"
                  : "Select a release…"
              }
              disabled={isUpgrading || upgradeOptions.length === 0}
            />
          </div>
          <Button
            type="button"
            size="sm"
            onClick={onUpgrade}
            disabled={!selected || isUpgrading}
          >
            {isUpgrading && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            Upgrade
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRollback}
            disabled={!installation.previousReleaseId || isRollingBack}
          >
            {isRollingBack && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            Rollback
            {installation.previousVersion
              ? ` to v${installation.previousVersion}`
              : ""}
          </Button>
          {!installation.previousReleaseId && (
            <p className="text-xs text-muted-foreground">
              No previous release is recorded for this installation.
            </p>
          )}
        </div>

        {message && (
          <p
            role="status"
            className="text-xs text-emerald-700 dark:text-emerald-300"
          >
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {sameTheme.length > 0 && (
          <div className="rounded-md border">
            <Table className="text-xs">
              <TableHeader className="bg-muted/40 text-left text-muted-foreground">
                <TableRow>
                  <TableHead scope="col" className="px-3 py-2 font-medium">
                    Version
                  </TableHead>
                  <TableHead scope="col" className="px-3 py-2 font-medium">
                    Status
                  </TableHead>
                  <TableHead scope="col" className="px-3 py-2 font-medium">
                    Published
                  </TableHead>
                  <TableHead scope="col" className="px-3 py-2 font-medium">
                    Release id
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y">
                {sameTheme.map((release) => {
                  const isCurrent = release.id === installation.releaseId;
                  return (
                    <TableRow
                      key={release.id}
                      className={isCurrent ? "bg-muted/30" : undefined}
                    >
                      <TableCell className="px-3 py-2 font-medium">
                        v{release.version}
                        {isCurrent && (
                          <span className="ml-2 text-xs text-muted-foreground">
                            current
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="px-3 py-2">{release.reviewStatus}</TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {formatDate(release.publishedAt)}
                      </TableCell>
                      <TableCell className="px-3 py-2 font-mono">{release.id}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
