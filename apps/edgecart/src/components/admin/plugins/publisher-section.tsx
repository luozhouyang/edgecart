import {
  ErrorPanel,
  StatusBadge,
} from "@/components/admin/plugins/plugin-registry-common";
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
import { Textarea } from "@/components/ui/textarea";
import {
  usePluginRegistryActions,
  usePluginRegistryPublishers,
  type PublisherWithKeys,
} from "@/hooks/use-plugin-registry";
import { adminErrorMessage } from "@/lib/admin/api";
import { useState } from "react";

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
      onCreated(created.key, created.publisherKey.name, publisher.name);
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

export function PublisherSection() {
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
        publicKey: publicKey.trim(),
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
            <Textarea
              id="publisher-public-key"
              value={publicKey}
              onChange={(event) => setPublicKey(event.target.value)}
              maxLength={200}
              rows={2}
              required
              className="min-h-0 resize-y"
            />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? "Creating..." : "Create publisher"}
          </Button>
        </form>

        {isLoading ? (
          <Skeleton className="h-24 rounded-lg" />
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
                          {key.lastUsedAt
                            ? `last used ${new Date(
                                key.lastUsedAt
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
