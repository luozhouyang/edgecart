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
import { useCurrentStore, useUpdateStore } from "@/hooks/use-stores";
import { adminErrorMessage, uploadAdminImage } from "@/lib/admin/api";
import type { Store } from "@/types/store";
import type { UpdateStoreRequest, StoreStatus } from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { ImagePlus, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

export const Route = createFileRoute("/admin/settings/store")({
  head: () => ({ meta: [{ title: "Store settings — EdgeCart" }] }),
  component: StoreSettingsPage,
});

interface StoreSettingsForm {
  name: string;
  handle: string;
  domain: string;
  description: string;
  logoUrl: string;
  timezone: string;
  status: StoreStatus;
}

const STATUS_OPTIONS: StoreStatus[] = ["active", "inactive", "suspended"];

function formFromStore(store: Store): StoreSettingsForm {
  return {
    name: store.name,
    handle: store.handle,
    domain: store.domain ?? "",
    description: store.description ?? "",
    logoUrl: store.logo_url ?? "",
    timezone: store.timezone,
    status: store.status,
  };
}

function StoreSettingsPage() {
  const { currentStore, currentStoreId, currentRole } = useCurrentStore();
  const { updateStore, isUpdating } = useUpdateStore();
  const [form, setForm] = useState<StoreSettingsForm | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const canEdit = currentRole === "owner" || currentRole === "admin";

  useEffect(() => {
    if (!currentStore) {
      return;
    }
    setForm(formFromStore(currentStore));
  }, [currentStore?.id, currentStore?.updated_at]);

  if (!currentStore || !form) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-foreground" />
      </div>
    );
  }

  const currency =
    currentStore.supported_currencies.find((entry) => entry.is_default)
      ?.currency_code ??
    currentStore.supported_currencies[0]?.currency_code ??
    "—";
  const locale = currentStore.supported_locales[0]?.locale_code ?? "—";

  function updateField<K extends keyof StoreSettingsForm>(
    key: K,
    value: StoreSettingsForm[K]
  ) {
    setForm((current) => (current ? { ...current, [key]: value } : current));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || isUpdating) {
      return;
    }

    const name = form.name.trim();
    if (!name) {
      setError("Store name is required.");
      return;
    }

    setError(null);
    setMessage(null);

    const payload: UpdateStoreRequest = {
      name,
      handle: form.handle.trim() || undefined,
      domain: form.domain.trim(),
      description: form.description.trim(),
      logo_url: form.logoUrl.trim(),
      timezone: form.timezone.trim() || "UTC",
      status: form.status,
    };

    try {
      await updateStore({ id: currentStore!.id, data: payload });
      setMessage("Store settings saved.");
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function handleUpload(file: File) {
    if (!currentStoreId || uploading) {
      return;
    }

    setUploading(true);
    setError(null);
    setMessage(null);

    try {
      const uploaded = await uploadAdminImage(currentStoreId, file);
      updateField("logoUrl", uploaded.url);
      setMessage("Logo uploaded. Save the settings to keep it.");
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setUploading(false);
    }
  }

  function resetForm() {
    setForm(formFromStore(currentStore!));
    setError(null);
    setMessage(null);
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-8">
      <div>
        <h1 className="text-2xl font-bold">Store settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          This deployment runs one store. Update its identity and storefront
          details here.
        </p>
      </div>

      {!canEdit ? (
        <Card>
          <CardContent className="p-4 text-sm text-muted-foreground">
            You can view these settings, but only the store owner or an admin
            can change them.
          </CardContent>
        </Card>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Store details</CardTitle>
            <CardDescription>
              The name and logo appear in the storefront header and emails.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="store-name">Name</Label>
              <Input
                id="store-name"
                value={form.name}
                onChange={(event) => updateField("name", event.target.value)}
                maxLength={120}
                required
                disabled={!canEdit || isUpdating}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="store-handle">Handle</Label>
              <Input
                id="store-handle"
                value={form.handle}
                onChange={(event) => updateField("handle", event.target.value)}
                maxLength={80}
                disabled={!canEdit || isUpdating}
              />
              <p className="text-xs text-muted-foreground">
                Used by storefront API clients that address the store directly.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="store-domain">Domain</Label>
              <Input
                id="store-domain"
                value={form.domain}
                onChange={(event) => updateField("domain", event.target.value)}
                placeholder="shop.example.com"
                maxLength={253}
                disabled={!canEdit || isUpdating}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="store-timezone">Timezone</Label>
              <Input
                id="store-timezone"
                value={form.timezone}
                onChange={(event) => updateField("timezone", event.target.value)}
                placeholder="UTC"
                maxLength={64}
                disabled={!canEdit || isUpdating}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="store-status">Status</Label>
              <select
                id="store-status"
                value={form.status}
                onChange={(event) =>
                  updateField("status", event.target.value as StoreStatus)
                }
                disabled={!canEdit || isUpdating}
                className="h-9 w-full rounded-md border bg-transparent px-2 text-sm capitalize disabled:pointer-events-none disabled:opacity-50"
              >
                {STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Only an active store is served by the storefront.
              </p>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="store-description">Description</Label>
              <textarea
                id="store-description"
                value={form.description}
                onChange={(event) =>
                  updateField("description", event.target.value)
                }
                rows={3}
                maxLength={2000}
                disabled={!canEdit || isUpdating}
                className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80"
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Logo</CardTitle>
            <CardDescription>
              Upload a square image. It appears in the storefront header.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-4">
            {form.logoUrl ? (
              <img
                src={form.logoUrl}
                alt="Store logo"
                className="h-16 w-16 rounded-lg border object-cover"
              />
            ) : (
              <div className="flex h-16 w-16 items-center justify-center rounded-lg border bg-muted">
                <ImagePlus className="h-6 w-6 text-muted-foreground" />
              </div>
            )}
            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium hover:bg-muted">
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ImagePlus className="h-4 w-4" />
              )}
              {uploading ? "Uploading…" : "Upload logo"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
                className="sr-only"
                disabled={!canEdit || uploading || isUpdating}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    void handleUpload(file);
                  }
                  event.target.value = "";
                }}
              />
            </label>
            {form.logoUrl ? (
              <Button
                type="button"
                variant="outline"
                disabled={!canEdit || isUpdating}
                onClick={() => updateField("logoUrl", "")}
              >
                Remove logo
              </Button>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Store defaults</CardTitle>
            <CardDescription>
              Currency and locale are set when the store is created. Editing
              them after products and regions exist is not supported yet.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm sm:grid-cols-3">
            <div>
              <div className="text-muted-foreground">Currency</div>
              <div className="mt-1 font-medium uppercase">{currency}</div>
            </div>
            <div>
              <div className="text-muted-foreground">Locale</div>
              <div className="mt-1 font-medium">{locale}</div>
            </div>
            <div>
              <div className="text-muted-foreground">Store ID</div>
              <div className="mt-1 truncate font-mono text-xs">
                {currentStore.id}
              </div>
            </div>
          </CardContent>
        </Card>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {message ? (
          <p className="text-sm text-muted-foreground">{message}</p>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={resetForm}
            disabled={!canEdit || isUpdating}
          >
            Reset
          </Button>
          <Button type="submit" disabled={!canEdit || isUpdating}>
            {isUpdating ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </div>
  );
}
