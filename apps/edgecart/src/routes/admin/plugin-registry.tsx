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
import {
  currentPeriod,
  usePluginRegistryActions,
  usePluginRegistryPublishers,
  usePluginRegistryReleases,
  usePluginRegistryUsage,
  type PublisherWithKeys,
  type RegistryRelease,
} from "@/hooks/use-plugin-registry";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/admin/plugin-registry")({
  head: () => ({ meta: [{ title: "Plugin Registry — EdgeCart" }] }),
  component: PluginRegistryPage,
});

function ErrorPanel({ error }: { error: Error | null | undefined }) {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
    >
      {adminErrorMessage(error)}
    </div>
  );
}

function StatusBadge({ value }: { value: string }) {
  const tone =
    value === "approved"
      ? "bg-emerald-500/10 text-emerald-700"
      : value === "rejected"
        ? "bg-destructive/10 text-destructive"
        : "bg-amber-500/10 text-amber-700";
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs ${tone}`}>
      {value}
    </span>
  );
}

function PluginRegistryPage() {
  const { currentStore } = useCurrentStore();

  if (!currentStore) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage the plugin registry.
      </div>
    );
  }

  return (
    <div className="space-y-8 p-8">
      <div>
        <h1 className="text-2xl font-bold">Plugin registry</h1>
        <p className="text-sm text-muted-foreground">
          Publishers, release review, the yank kill switch, and monthly
          invocation usage for {currentStore.name}.
        </p>
        <a
          href="/admin/plugins"
          className="mt-2 inline-block text-sm underline underline-offset-4"
        >
          View installed plugins
        </a>
      </div>
      <PublisherSection />
      <ReleaseSection />
      <UsageSection />
    </div>
  );
}

function KeyCreator({
  publisher,
  onCreated,
}: {
  publisher: PublisherWithKeys;
  onCreated: (key: string, keyName: string, publisherName: string) => void;
}) {
  const actions = usePluginRegistryActions();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await actions.createPublisherKey(
        publisher.id,
        name.trim()
      );
      onCreated(created.key, created.publisher_key.name, publisher.name);
      setName("");
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error(String(cause)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <div className="flex flex-col gap-1">
        <Label htmlFor={`key-name-${publisher.id}`}>Key name</Label>
        <Input
          id={`key-name-${publisher.id}`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="CI deploy key"
          maxLength={100}
          required
        />
      </div>
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? "Creating..." : "Create API key"}
      </Button>
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {adminErrorMessage(error)}
        </span>
      ) : null}
    </form>
  );
}

function PublisherSection() {
  const { publishers, error, isLoading, mutate } =
    usePluginRegistryPublishers();
  const actions = usePluginRegistryActions();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [homepage, setHomepage] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<Error | null>(null);
  const [rawKey, setRawKey] = useState<{
    key: string;
    keyName: string;
    publisherName: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  async function createPublisher(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setActionError(null);
    try {
      await actions.createPublisher({
        name: name.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(homepage.trim() ? { homepage: homepage.trim() } : {}),
        public_key: publicKey.trim(),
      });
      setName("");
      setEmail("");
      setHomepage("");
      setPublicKey("");
      await mutate();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause : new Error(String(cause)));
    } finally {
      setBusy(false);
    }
  }

  async function suspend(publisher: PublisherWithKeys) {
    setActionError(null);
    try {
      await actions.suspendPublisher(publisher.id);
      await mutate();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause : new Error(String(cause)));
    }
  }

  async function revoke(publisher: PublisherWithKeys, keyId: string) {
    setActionError(null);
    try {
      await actions.revokePublisherKey(publisher.id, keyId);
      await mutate();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause : new Error(String(cause)));
    }
  }

  async function copyRawKey() {
    if (!rawKey) return;
    try {
      await navigator.clipboard.writeText(rawKey.key);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Publishers</CardTitle>
        <CardDescription>
          Public keys are base64 SPKI Ed25519. API keys are shown once at
          creation; only a hash and an 8-character prefix are stored.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <ErrorPanel error={error ?? actionError} />

        {rawKey ? (
          <div
            role="status"
            className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4"
          >
            <p className="text-sm font-medium">
              API key for {rawKey.publisherName} ({rawKey.keyName}) — copy it
              now, it will not be shown again.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="break-all rounded bg-muted px-2 py-1 text-xs">
                {rawKey.key}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={copyRawKey}
                aria-label="Copy the new API key"
              >
                {copied ? "Copied" : "Copy key"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRawKey(null)}
              >
                Dismiss
              </Button>
            </div>
          </div>
        ) : null}

        <form onSubmit={createPublisher} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="publisher-name">Name</Label>
              <Input
                id="publisher-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="publisher-email">Email (optional)</Label>
              <Input
                id="publisher-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={320}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="publisher-homepage">
                Homepage (optional)
              </Label>
              <Input
                id="publisher-homepage"
                value={homepage}
                onChange={(event) => setHomepage(event.target.value)}
                maxLength={500}
              />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="publisher-public-key">
              Ed25519 public key (base64 SPKI)
            </Label>
            <textarea
              id="publisher-public-key"
              value={publicKey}
              onChange={(event) => setPublicKey(event.target.value)}
              maxLength={200}
              rows={2}
              required
              className="w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? "Creating..." : "Create publisher"}
          </Button>
        </form>

        {isLoading ? (
          <div className="h-24 animate-pulse rounded-lg bg-muted" />
        ) : publishers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No publishers yet.
          </p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {publishers.map((publisher) => (
              <li key={publisher.id} className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{publisher.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {publisher.email ?? "No email"}
                      {publisher.homepage
                        ? ` · ${publisher.homepage}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge value={publisher.status} />
                    {publisher.status === "active" ? (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => suspend(publisher)}
                      >
                        Suspend publisher
                      </Button>
                    ) : null}
                  </div>
                </div>
                <KeyCreator
                  publisher={publisher}
                  onCreated={(key, keyName, publisherName) => {
                    setCopied(false);
                    setRawKey({ key, keyName, publisherName });
                    void mutate();
                  }}
                />
                {publisher.keys.length > 0 ? (
                  <ul className="space-y-1 text-xs">
                    {publisher.keys.map((key) => (
                      <li
                        key={key.id}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <code className="rounded bg-muted px-1.5 py-0.5">
                          {key.prefix}…
                        </code>
                        <span>{key.name}</span>
                        <span className="text-muted-foreground">
                          {key.last_used_at
                            ? `last used ${new Date(
                                key.last_used_at
                              ).toLocaleString()}`
                            : "never used"}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => revoke(publisher, key.id)}
                          aria-label={`Revoke key ${key.name} for ${publisher.name}`}
                        >
                          Revoke
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No active API keys.
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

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
            {release.plugin_id}@{release.version}
          </p>
          <p className="text-xs text-muted-foreground">
            {release.publisher?.name ?? "Operator publish"} ·{" "}
            {new Date(release.published_at).toLocaleString()}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge value={release.review_status} />
          {release.yanked_at ? (
            <span className="inline-flex rounded-full bg-destructive/10 px-2 py-0.5 text-xs text-destructive">
              yanked
            </span>
          ) : null}
        </div>
      </div>

      <p className="break-all font-mono text-xs text-muted-foreground">
        trust {release.trust_hash}
      </p>

      {release.review_status === "pending" ? (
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

      <div className="flex flex-wrap gap-2">
        {release.yanked_at ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              run(() => actions.reinstateRelease(release.id))
            }
          >
            Reinstate
          </Button>
        ) : (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={() => run(() => actions.yankRelease(release.id))}
          >
            Yank release
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {adminErrorMessage(error)}
        </p>
      ) : null}
    </li>
  );
}

const PAGE_SIZE = 50;

function ReleaseSection() {
  const [reviewStatus, setReviewStatus] = useState("pending");
  const [page, setPage] = useState(0);
  const { releases, count, error, isLoading, mutate } =
    usePluginRegistryReleases({
      reviewStatus: reviewStatus || undefined,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    });

  const totalPages = Math.ceil(count / PAGE_SIZE);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Release review</CardTitle>
        <CardDescription>
          Publisher releases enter as pending. Only approved, non-yanked
          releases are installable; yanking stops existing installations
          immediately.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ErrorPanel error={error} />
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Review status</span>
          <select
            value={reviewStatus}
            onChange={(event) => {
              setReviewStatus(event.target.value);
              setPage(0);
            }}
            className="h-8 rounded-md border bg-transparent px-2 text-sm"
            aria-label="Filter releases by review status"
          >
            <option value="">All</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
        </label>

        {isLoading ? (
          <div className="h-32 animate-pulse rounded-lg bg-muted" />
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

        {totalPages > 1 ? (
          <div className="flex items-center justify-end gap-3 text-sm">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPage((current) => Math.max(0, current - 1))}
              disabled={page === 0}
            >
              Previous
            </Button>
            <span className="text-muted-foreground">
              Page {page + 1} of {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setPage((current) =>
                  current + 1 < totalPages ? current + 1 : current
                )
              }
              disabled={page + 1 >= totalPages}
            >
              Next
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function UsageSection() {
  const [period, setPeriod] = useState(currentPeriod());
  const { usage, error, isLoading } = usePluginRegistryUsage(period);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Monthly usage</CardTitle>
        <CardDescription>
          Invocation counters recorded per installation and UTC month.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ErrorPanel error={error} />
        <div className="flex flex-col gap-1 sm:max-w-48">
          <Label htmlFor="usage-period">Period</Label>
          <Input
            id="usage-period"
            type="month"
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
          />
        </div>
        {isLoading ? (
          <div className="h-24 animate-pulse rounded-lg bg-muted" />
        ) : usage.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No invocations recorded for {period}.
          </p>
        ) : (
          <div className="overflow-hidden rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5">Installation</th>
                  <th className="px-4 py-2.5 text-right">Invocations</th>
                  <th className="px-4 py-2.5 text-right">Errors</th>
                  <th className="px-4 py-2.5">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {usage.map((row) => (
                  <tr key={row.install_id}>
                    <td className="px-4 py-3 font-mono text-xs">
                      {row.install_id}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {row.invocations}
                    </td>
                    <td className="px-4 py-3 text-right">{row.errors}</td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {new Date(row.updated_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
