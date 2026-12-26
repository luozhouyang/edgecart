import { createFileRoute } from "@tanstack/react-router";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import type { UploadObjectListResponse } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function formatDate(value: string | null | undefined): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function StorageSettingsPage() {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } =
    useQuery<UploadObjectListResponse>({
      queryKey: ["uploads", storeId ?? "none"],
      queryFn: () => api!.uploads.listObjects(),
      enabled: Boolean(storeId && api),
    });
  const [cleaning, setCleaning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const uploads = data?.uploads ?? [];

  async function handleCleanup() {
    if (!api || cleaning) {
      return;
    }
    setCleaning(true);
    setMessage(null);
    setActionError(null);
    try {
      const result = await api.uploads.cleanup();
      setMessage(
        `Cleanup scanned ${result.scanned} object(s), deleted ${result.deleted}, kept ${result.kept}.`
      );
      await mutate();
    } catch (cause) {
      setActionError(adminErrorMessage(cause));
    } finally {
      setCleaning(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-8">
      <SettingsBackLink />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Storage</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Uploads stored in R2: product images, product, variant and
            inventory-item thumbnails, and the store logo. An object is
            removed 24 hours after upload unless a live row still references
            it. Manual cleanup only sweeps this store; the scheduled sweep
            covers every store.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => {
            void handleCleanup();
          }}
          disabled={!api || cleaning}
        >
          {cleaning ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          {cleaning ? "Cleaning…" : "Clean up now"}
        </Button>
      </div>

      {message ? (
        <p className="text-sm text-muted-foreground">{message}</p>
      ) : null}
      {actionError ? (
        <p role="alert" className="text-sm text-destructive">
          {actionError}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Recent uploads</CardTitle>
          <CardDescription>
            The newest {uploads.length} object(s) registered for this store.
            Deleted rows stay listed for reference.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {adminErrorMessage(error)}
            </p>
          ) : isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading uploads…
            </div>
          ) : uploads.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No uploads have been registered yet.
            </p>
          ) : (
            <div className="rounded-lg border">
              <Table className="text-sm">
                <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <TableRow>
                    <TableHead className="px-3 py-2 font-medium">Object key</TableHead>
                    <TableHead className="px-3 py-2 font-medium">Type</TableHead>
                    <TableHead className="px-3 py-2 font-medium">Size</TableHead>
                    <TableHead className="px-3 py-2 font-medium">Uploaded</TableHead>
                    <TableHead className="px-3 py-2 font-medium">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y">
                  {uploads.map((upload) => (
                    <TableRow key={upload.id}>
                      <TableCell className="max-w-xs truncate px-3 py-2 font-mono text-xs">
                        {upload.r2Key}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {upload.contentType}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {formatBytes(upload.size)}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {formatDate(upload.createdAt)}
                      </TableCell>
                      <TableCell className="px-3 py-2">
                        {upload.deletedAt ? (
                          <span className="text-muted-foreground">
                            Deleted {formatDate(upload.deletedAt)}
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            Active
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export const Route = createFileRoute("/admin/settings/storage")({
  head: () => ({ meta: [{ title: "Storage — EdgeCart" }] }),
  component: StorageSettingsPage,
});
