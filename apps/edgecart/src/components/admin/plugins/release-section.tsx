import { ListPagination } from "@/components/admin/list-pagination";
import {
  ErrorPanel,
  StatusBadge,
} from "@/components/admin/plugins/plugin-registry-common";
import { SelectField } from "@/components/common/select-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  usePluginRegistryActions,
  usePluginRegistryReleases,
  type RegistryRelease,
} from "@/hooks/use-plugin-registry";
import { adminErrorMessage } from "@/lib/admin/api";
import { useState } from "react";

function ReleaseRow({
  release,
  onChanged,
}: {
  release: RegistryRelease;
  onChanged: () => Promise<void>;
}) {
  const actions = usePluginRegistryActions();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function run<T>(action: () => Promise<T>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error(String(cause)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">
            {release.pluginId}@{release.version}
          </p>
          <p className="text-xs text-muted-foreground">
            {release.publisher?.name ?? "Operator publish"} ·{" "}
            {new Date(release.publishedAt).toLocaleString()}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge value={release.reviewStatus} />
          {release.yankedAt ? (
            <Badge variant="destructive" className="h-auto py-0.5">
              yanked
            </Badge>
          ) : null}
          {release.marketplaceRevokedAt ? (
            <Badge variant="destructive" className="h-auto py-0.5">
              marketplace revoked
            </Badge>
          ) : null}
        </div>
      </div>

      <p className="break-all font-mono text-xs text-muted-foreground">
        trust {release.trustHash}
      </p>

      {release.reviewStatus === "pending" ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-64 flex-1 flex-col gap-1">
            <Label htmlFor={`review-note-${release.id}`}>
              Review note (optional)
            </Label>
            <Input
              id={`review-note-${release.id}`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={1_000}
            />
          </div>
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              run(() =>
                actions.approveRelease(release.id, note.trim() || undefined)
              )
            }
          >
            Approve
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() =>
              run(() =>
                actions.rejectRelease(release.id, note.trim() || undefined)
              )
            }
          >
            Reject
          </Button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {adminErrorMessage(error)}
        </p>
      ) : null}
    </li>
  );
}
const PAGE_SIZE = 50;

export function ReleaseSection() {
  const [reviewStatus, setReviewStatus] = useState("pending");
  const [offset, setOffset] = useState(0);
  const { releases, count, error, isLoading, mutate } =
    usePluginRegistryReleases({
      reviewStatus: reviewStatus || undefined,
      limit: PAGE_SIZE,
      offset,
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Release review</CardTitle>
        <CardDescription>
          Publisher releases enter as pending. Only approved releases that are
          neither yanked nor marketplace-revoked are installable; historical
          yanked and marketplace-revoked releases remain blocked.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ErrorPanel error={error} />
        <div className="flex items-center gap-2 text-sm">
          <Label
            htmlFor="registry-review-status"
            className="font-normal text-muted-foreground"
          >
            Review status
          </Label>
          <SelectField
            id="registry-review-status"
            aria-label="Filter releases by review status"
            value={reviewStatus}
            onValueChange={(next) => {
              setReviewStatus(next);
              setOffset(0);
            }}
            options={[
              { value: "", label: "All" },
              { value: "pending", label: "Pending" },
              { value: "approved", label: "Approved" },
              { value: "rejected", label: "Rejected" },
            ]}
            placeholder="All"
            className="h-8 w-36"
          />
        </div>

        {isLoading ? (
          <Skeleton className="h-32 rounded-lg" />
        ) : releases.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No releases match this filter.
          </p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {releases.map((release) => (
              <ReleaseRow
                key={release.id}
                release={release}
                onChanged={async () => {
                  await mutate();
                }}
              />
            ))}
          </ul>
        )}

        <ListPagination
          count={count}
          limit={PAGE_SIZE}
          offset={offset}
          onOffsetChange={setOffset}
        />
      </CardContent>
    </Card>
  );
}
