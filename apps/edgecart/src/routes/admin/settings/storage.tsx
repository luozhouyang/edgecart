import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { adminErrorMessage } from "@/lib/admin/api";
import { createFileRoute } from "@tanstack/react-router";
import { Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/settings/storage")({
  head: () => ({ meta: [{ title: "Storage — EdgeCart" }] }),
  component: StorageSettingsPage,
});

interface UploadObjectView {
  id: string;
  storeId: string;
  r2Key: string;
  contentType: string;
  size: number;
  sha256: string;
  url: string;
  createdAt: string;
  deletedAt: string | null;
}

interface UploadObjectsResponse {
  uploads: UploadObjectView[];
  count: number;
}

interface CleanupResponse {
  cleanup: { scanned: number; deleted: number; kept: number };
}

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
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<UploadObjectsResponse>(
    storeId ? ["uploads", storeId] : null,
    () => request!<UploadObjectsResponse>("/uploads/objects"),
    { revalidateOnFocus: false }
  );
  const [cleaning, setCleaning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const uploads = data?.uploads ?? [];

  async function handleCleanup() {
    if (!request || cleaning) {
      return;
    }
    setCleaning(true);
    setMessage(null);
    setActionError(null);
    try {
      const result = await request!<CleanupResponse>("/uploads/cleanup", {
        method: "POST",
      });
      setMessage(
        `Cleanup scanned ${result.cleanup.scanned} object(s), deleted ${result.cleanup.deleted}, kept ${result.cleanup.kept}.`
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
          disabled={!request || cleaning}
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
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Object key</th>
                    <th className="px-3 py-2 font-medium">Type</th>
                    <th className="px-3 py-2 font-medium">Size</th>
                    <th className="px-3 py-2 font-medium">Uploaded</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {uploads.map((upload) => (
                    <tr key={upload.id}>
                      <td className="max-w-xs truncate px-3 py-2 font-mono text-xs">
                        {upload.r2Key}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {upload.contentType}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {formatBytes(upload.size)}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {formatDate(upload.createdAt)}
                      </td>
                      <td className="px-3 py-2">
                        {upload.deletedAt ? (
                          <span className="text-muted-foreground">
                            Deleted {formatDate(upload.deletedAt)}
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            Active
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
