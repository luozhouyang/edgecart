import { createFileRoute } from "@tanstack/react-router";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { useConfirm } from "@/components/common/confirm-dialog";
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
import { Textarea } from "@/components/ui/textarea";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore, useUpdateStore } from "@/hooks/use-stores";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { adminErrorMessage, uploadAdminImage } from "@/lib/admin/api";
import type { Store } from "@/types/store";
import type {
  StoreLocaleDTO,
  StoreStatus,
  UpdateStoreRequest,
} from "@edgecart/contract";
import { ImagePlus, Loader2, Star } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";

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
    logoUrl: store.logoUrl ?? "",
    timezone: store.timezone,
    status: store.status,
  };
}

function StoreSettingsPage() {
  const { currentStore, currentStoreId, currentRole } = useCurrentStore();
  const { api } = useAdminApi();
  const { updateStore, isUpdating } = useUpdateStore();
  const {
    data: localeData,
    error: localeLoadError,
    refetch: mutateLocales,
  } = useQuery<{ locales: StoreLocaleDTO[] }>({
    queryKey: ["admin-store-locales", currentStoreId ?? "none"],
    queryFn: () => api!.stores.locales.list(),
    enabled: Boolean(currentStoreId && api),
  });
  const [form, setForm] = useState<StoreSettingsForm | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [newLocale, setNewLocale] = useState("");
  const [localeError, setLocaleError] = useState<string | null>(null);
  const [localeBusy, setLocaleBusy] = useState(false);
  const [metafieldDirty, setMetafieldDirty] = useState(false);
  const [metafieldResetKey, setMetafieldResetKey] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();

  useUnsavedChangesGuard({
    dirty: metafieldDirty,
    message: "Discard unsaved metafield changes and leave store settings?",
  });

  const canEdit = currentRole === "owner" || currentRole === "admin";

  useEffect(() => {
    if (!currentStore) {
      return;
    }
    setForm(formFromStore(currentStore));
  }, [currentStore?.id, currentStore?.updatedAt]);

  if (!currentStore || !form) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Skeleton className="h-8 w-8 rounded-full" />
      </div>
    );
  }

  const currency =
    currentStore.supportedCurrencies.find((entry) => entry.isDefault)
      ?.currencyCode ??
    currentStore.supportedCurrencies[0]?.currencyCode ??
    "—";
  const locales = localeData?.locales ?? currentStore.supportedLocales;
  const locale =
    locales.find((entry) => entry.isDefault)?.localeCode ?? "—";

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
      logoUrl: form.logoUrl.trim(),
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
    setMetafieldDirty(false);
    setMetafieldResetKey((current) => current + 1);
  }

  async function addLocale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const localeCode = newLocale.trim();
    if (!localeCode || localeBusy) {
      return;
    }

    setLocaleError(null);
    setLocaleBusy(true);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.stores.locales.create({ localeCode });
      setNewLocale("");
      await mutateLocales();
    } catch (cause) {
      setLocaleError(adminErrorMessage(cause));
    } finally {
      setLocaleBusy(false);
    }
  }

  async function setDefaultLocale(id: string) {
    if (localeBusy) {
      return;
    }

    setLocaleError(null);
    setLocaleBusy(true);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.stores.locales.setDefault(id);
      await mutateLocales();
    } catch (cause) {
      setLocaleError(adminErrorMessage(cause));
    } finally {
      setLocaleBusy(false);
    }
  }

  async function removeLocale(id: string) {
    const confirmed = await confirm({
      title: "Remove locale?",
      description: "Remove this locale from the store?",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!confirmed) {
      return;
    }

    setLocaleError(null);
    setLocaleBusy(true);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.stores.locales.delete(id);
      await mutateLocales();
    } catch (cause) {
      setLocaleError(adminErrorMessage(cause));
    } finally {
      setLocaleBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-8">
      <SettingsBackLink />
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
              <SelectField
                id="store-status"
                value={form.status}
                onValueChange={(next) =>
                  updateField("status", next as StoreStatus)
                }
                options={STATUS_OPTIONS.map((status) => ({
                  value: status,
                  label: status,
                }))}
                disabled={!canEdit || isUpdating}
                className="capitalize"
              />
              <p className="text-xs text-muted-foreground">
                Only an active store is served by the storefront.
              </p>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="store-description">Description</Label>
              <Textarea
                id="store-description"
                value={form.description}
                onChange={(event) =>
                  updateField("description", event.target.value)
                }
                rows={3}
                maxLength={2000}
                disabled={!canEdit || isUpdating}
                className="resize-y"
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
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={!canEdit || uploading || isUpdating}
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ImagePlus className="h-4 w-4" />
              )}
              {uploading ? "Uploading…" : "Upload logo"}
            </Button>
            <Input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
              className="sr-only"
              aria-label="Upload logo"
              tabIndex={-1}
              disabled={!canEdit || uploading || isUpdating}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  void handleUpload(file);
                }
                event.target.value = "";
              }}
            />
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
              The default currency and locale identify the storefront's primary
              language and pricing currency.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm sm:grid-cols-3">
            <div>
              <div className="text-muted-foreground">Currency</div>
              <div className="mt-1 font-medium uppercase">{currency}</div>
            </div>
            <div>
              <div className="text-muted-foreground">Default locale</div>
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

        <MetafieldsEditor
          ownerType="store"
          ownerId={currentStore.id}
          resetKey={metafieldResetKey}
          onDirtyChange={setMetafieldDirty}
        />

        <Card>
          <CardHeader>
            <CardTitle>Locales</CardTitle>
            <CardDescription>
              Storefront locale choices. One locale is the default for new
              visitors.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!localeData ? (
              localeLoadError ? (
                <p role="alert" className="text-sm text-destructive">
                  Could not load locales. Refresh the page to try again.
                </p>
              ) : (
                <Skeleton className="h-16" />
              )
            ) : locales.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No locales yet. Add one below.
              </p>
            ) : (
              <ul className="divide-y rounded-md border text-sm">
                {locales.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <span className="font-medium">{entry.localeCode}</span>
                    <span className="flex items-center gap-2">
                      {entry.isDefault ? (
                        <Badge variant="secondary" className="gap-1 font-normal">
                          <Star className="h-3 w-3" /> Default
                        </Badge>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!canEdit || localeBusy}
                          onClick={() => {
                            void setDefaultLocale(entry.id);
                          }}
                        >
                          Set default
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!canEdit || localeBusy || entry.isDefault}
                        onClick={() => {
                          void removeLocale(entry.id);
                        }}
                      >
                        Remove
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <form onSubmit={addLocale} className="flex items-end gap-2">
              <div className="flex flex-col gap-1 text-sm">
                <Label
                  htmlFor="store-new-locale"
                  className="font-normal text-muted-foreground"
                >
                  Add locale
                </Label>
                <Input
                  id="store-new-locale"
                  value={newLocale}
                  onChange={(event) => setNewLocale(event.target.value)}
                  placeholder="fr-FR"
                  maxLength={35}
                  disabled={!canEdit || localeBusy}
                  className="w-40"
                />
              </div>
              <Button type="submit" disabled={!canEdit || localeBusy}>
                {localeBusy ? "Saving…" : "Add locale"}
              </Button>
            </form>

            {localeError ? (
              <p role="alert" className="text-sm text-destructive">
                {localeError}
              </p>
            ) : null}
          </CardContent>
        </Card>

        {error || localeLoadError ? (
          <p role="alert" className="text-sm text-destructive">
            {error ?? adminErrorMessage(localeLoadError)}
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

export const Route = createFileRoute("/admin/settings/store")({
  head: () => ({ meta: [{ title: "Store settings — EdgeCart" }] }),
  component: StoreSettingsPage,
});
