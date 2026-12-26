import { ListPagination } from "@/components/admin/list-pagination";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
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
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import {
  AdminApiError,
  adminErrorMessage,
  type AdminApi,
} from "@/lib/admin/api";
import { isFormDirty } from "@/lib/admin/form-dirty";
import {
  METAFIELD_OWNER_TYPES,
  METAFIELD_STOREFRONT_VISIBILITIES,
  METAFIELD_TYPES,
  type CreateMetafieldDefinitionRequest,
  type MetafieldDefinitionDTO,
  type MetafieldDefinitionListResponse,
  type MetafieldOwnerType,
  type MetafieldStorefrontVisibility,
  type MetafieldType,
  type MetafieldValidations,
  type UpdateMetafieldDefinitionRequest,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/settings/custom-data")({
  head: () => ({ meta: [{ title: "Custom data — EdgeCart" }] }),
  component: CustomDataSettingsPage,
});

const OWNER_TYPE_LABELS: Record<MetafieldOwnerType, string> = {
  product: "Products",
  product_variant: "Product variants",
  collection: "Collections",
  category: "Categories",
  customer: "Customers",
  order: "Orders",
  store: "Store",
};

const OWNER_TYPE_DESCRIPTIONS: Record<MetafieldOwnerType, string> = {
  product: "Custom fields attached to products.",
  product_variant: "Custom fields attached to individual variants.",
  collection: "Custom fields attached to collections.",
  category: "Custom fields attached to categories.",
  customer: "Custom fields attached to customer records.",
  order: "Custom fields attached to orders.",
  store: "Custom fields attached to the store itself.",
};

const TYPE_LABELS: Record<MetafieldType, string> = {
  single_line_text: "Single-line text",
  multi_line_text: "Multi-line text",
  integer: "Integer",
  decimal: "Decimal",
  boolean: "Boolean",
  date: "Date",
  date_time: "Date and time",
  url: "URL",
  json: "JSON",
  "list.single_line_text": "List of single-line text",
  "list.integer": "List of integers",
  "list.decimal": "List of decimals",
};

const DEFINITIONS_PAGE_SIZE = 100;
const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const PUBLIC_OWNER_TYPES: readonly MetafieldOwnerType[] = [
  "product",
  "product_variant",
  "collection",
  "category",
];

function supportsStorefrontPublic(ownerType: MetafieldOwnerType): boolean {
  return PUBLIC_OWNER_TYPES.includes(ownerType);
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function typeShape(type: MetafieldType): {
  isList: boolean;
  isText: boolean;
  isNumber: boolean;
} {
  const isList = type.startsWith("list.");
  const base = isList ? type.slice(5) : type;
  return {
    isList,
    isText: base === "single_line_text" || base === "multi_line_text",
    isNumber: base === "integer" || base === "decimal",
  };
}

function CustomDataSettingsPage() {
  const { currentStoreId, currentRole } = useCurrentStore();
  const { api } = useAdminRequest();
  const [dialog, setDialog] = useState<
    | { mode: "create" }
    | { mode: "edit"; definition: MetafieldDefinitionDTO }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    setOffset(0);
  }, [currentStoreId]);

  const {
    data,
    error: loadError,
    mutate,
  } = useSWR<MetafieldDefinitionListResponse>(
    currentStoreId
      ? ["admin-metafield-definitions", currentStoreId, offset]
      : null,
    () =>
      api!.metafields.listDefinitions({
        limit: DEFINITIONS_PAGE_SIZE,
        offset,
        order: "name",
      }),
    { revalidateOnFocus: false }
  );

  useEffect(() => {
    if (!data || offset === 0 || offset < data.count) {
      return;
    }
    setOffset(
      Math.floor(
        Math.max(0, data.count - 1) / DEFINITIONS_PAGE_SIZE
      ) * DEFINITIONS_PAGE_SIZE
    );
  }, [data, offset]);

  const canEdit = currentRole === "owner" || currentRole === "admin";
  const definitions = data?.metafieldDefinitions ?? [];
  const groups = METAFIELD_OWNER_TYPES.map((ownerType) => ({
    ownerType,
    items: definitions.filter(
      (definition) => definition.ownerType === ownerType
    ),
  })).filter((group) => group.items.length > 0);

  async function handleDelete(definition: MetafieldDefinitionDTO) {
    if (!api || busyId) {
      return;
    }
    const hasValues = definition.valueCount > 0;
    const prompt = hasValues
      ? `"${definition.name}" has ${definition.valueCount} stored value(s). Delete the definition and all of its values?`
      : `Delete the "${definition.name}" definition?`;
    if (!window.confirm(prompt)) {
      return;
    }

    setError(null);
    setBusyId(definition.id);
    try {
      await api.metafields.deleteDefinition(
        definition.id,
        hasValues ? { force: true } : undefined
      );
      await mutate();
    } catch (cause) {
      if (
        !hasValues &&
        cause instanceof AdminApiError &&
        cause.status === 409
      ) {
        const confirmed = window.confirm(
          `"${definition.name}" now has stored values. Delete it and all values anyway?`
        );
        if (confirmed) {
          try {
            await api.metafields.deleteDefinition(definition.id, {
              force: true,
            });
            await mutate();
            return;
          } catch (forceCause) {
            setError(adminErrorMessage(forceCause));
            return;
          }
        }
      }
      setError(adminErrorMessage(cause));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-8">
      <SettingsBackLink />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Custom data</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Define typed metafields for products, variants, collections,
            categories, customers, orders and the store. Public definitions can
            be exposed to the storefront.
          </p>
        </div>
        {canEdit ? (
          <Button
            type="button"
            onClick={() => {
              setDialog({ mode: "create" });
            }}
          >
            <Plus className="h-4 w-4" /> New definition
          </Button>
        ) : null}
      </div>

      {!canEdit ? (
        <Card>
          <CardContent className="p-4 text-sm text-muted-foreground">
            You can view metafield definitions, but only the store owner or an
            admin can change them.
          </CardContent>
        </Card>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {adminErrorMessage(loadError)}
        </div>
      ) : null}

      {!data && !loadError ? (
        <div className="h-40 animate-pulse rounded-lg bg-muted" />
      ) : data && groups.length === 0 ? (
        <Card>
          <CardContent className="p-5 text-sm text-muted-foreground">
            No metafield definitions yet. Create one to add typed custom data
            to your resources.
          </CardContent>
        </Card>
      ) : (
        groups.map((group) => (
          <Card key={group.ownerType}>
            <CardHeader>
              <CardTitle>{OWNER_TYPE_LABELS[group.ownerType]}</CardTitle>
              <CardDescription>
                {OWNER_TYPE_DESCRIPTIONS[group.ownerType]}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Name</th>
                      <th className="px-3 py-2 font-medium">Key</th>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Visibility</th>
                      <th className="px-3 py-2 font-medium">Values</th>
                      <th className="px-3 py-2 font-medium">Updated</th>
                      {canEdit ? <th className="px-3 py-2" /> : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {group.items.map((definition) => {
                      const effectiveVisibility = supportsStorefrontPublic(
                        definition.ownerType
                      )
                        ? definition.storefrontVisibility
                        : "none";
                      return (
                      <tr key={definition.id}>
                        <td className="px-3 py-2">
                          <div className="font-medium">{definition.name}</div>
                          {definition.description ? (
                            <div className="max-w-xs truncate text-xs text-muted-foreground">
                              {definition.description}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">
                          {definition.namespace}.{definition.key}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {TYPE_LABELS[definition.type]}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={
                              effectiveVisibility === "public"
                                ? "rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900"
                                : "rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                            }
                          >
                            {effectiveVisibility}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {definition.valueCount}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {formatDate(definition.updatedAt)}
                        </td>
                        {canEdit ? (
                          <td className="px-3 py-2 text-right">
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setDialog({
                                    mode: "edit",
                                    definition,
                                  });
                                }}
                                className="text-muted-foreground hover:text-foreground"
                                aria-label={`Edit ${definition.name}`}
                              >
                                <Pencil className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleDelete(definition);
                                }}
                                disabled={busyId === definition.id}
                                className="text-muted-foreground hover:text-destructive disabled:opacity-50"
                                aria-label={`Delete ${definition.name}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </span>
                          </td>
                        ) : null}
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        ))
      )}

      {data ? (
        <ListPagination
          count={data.count}
          limit={data.limit ?? DEFINITIONS_PAGE_SIZE}
          offset={data.offset ?? offset}
          onOffsetChange={setOffset}
        />
      ) : null}

      {dialog && api ? (
        <MetafieldDefinitionDialog
          key={
            dialog.mode === "edit"
              ? `edit-${dialog.definition.id}`
              : "create"
          }
          api={api}
          definition={dialog.mode === "edit" ? dialog.definition : null}
          onClose={() => {
            setDialog(null);
          }}
          onSaved={async () => {
            await mutate();
          }}
        />
      ) : null}
    </div>
  );
}

interface DefinitionFormState {
  ownerType: MetafieldOwnerType;
  namespace: string;
  key: string;
  name: string;
  description: string;
  type: MetafieldType;
  storefrontVisibility: MetafieldStorefrontVisibility;
  minLength: string;
  maxLength: string;
  min: string;
  max: string;
  minItems: string;
  maxItems: string;
  regex: string;
  choices: string;
}

function formFromDefinition(
  definition: MetafieldDefinitionDTO | null
): DefinitionFormState {
  const validations = definition?.validations ?? {};
  return {
    ownerType: definition?.ownerType ?? "product",
    namespace: definition?.namespace ?? "",
    key: definition?.key ?? "",
    name: definition?.name ?? "",
    description: definition?.description ?? "",
    type: definition?.type ?? "single_line_text",
    storefrontVisibility:
      definition && supportsStorefrontPublic(definition.ownerType)
        ? definition.storefrontVisibility
        : "none",
    minLength: validations.minLength?.toString() ?? "",
    maxLength: validations.maxLength?.toString() ?? "",
    min: validations.min?.toString() ?? "",
    max: validations.max?.toString() ?? "",
    minItems: validations.minItems?.toString() ?? "",
    maxItems: validations.maxItems?.toString() ?? "",
    regex: validations.regex ?? "",
    choices: (validations.choices ?? []).join(", "),
  };
}

function parseNumberField(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new Error("Validation bounds must be valid numbers.");
  }
  return parsed;
}

function buildValidations(
  form: DefinitionFormState
): MetafieldValidations | null {
  const { isList, isText, isNumber } = typeShape(form.type);
  const validations: MetafieldValidations = {};
  if (isText) {
    const minLength = parseNumberField(form.minLength);
    const maxLength = parseNumberField(form.maxLength);
    if (minLength !== undefined) validations.minLength = minLength;
    if (maxLength !== undefined) validations.maxLength = maxLength;
    if (form.regex.trim()) {
      validations.regex = form.regex;
    }
    const choices = form.choices
      .split(",")
      .map((choice) => choice.trim())
      .filter((choice) => choice.length > 0);
    if (choices.length > 100) {
      throw new Error("At most 100 choices are allowed.");
    }
    if (choices.some((choice) => choice.length > 100)) {
      throw new Error("Each choice must be at most 100 characters.");
    }
    if (choices.length > 0) {
      validations.choices = choices;
    }
  }
  if (isNumber) {
    const min = parseNumberField(form.min);
    const max = parseNumberField(form.max);
    if (min !== undefined) validations.min = min;
    if (max !== undefined) validations.max = max;
  }
  if (isList) {
    const minItems = parseNumberField(form.minItems);
    const maxItems = parseNumberField(form.maxItems);
    if (minItems !== undefined) validations.minItems = minItems;
    if (maxItems !== undefined) validations.maxItems = maxItems;
  }
  return Object.keys(validations).length > 0 ? validations : null;
}

function MetafieldDefinitionDialog({
  api,
  definition,
  onClose,
  onSaved,
}: {
  api: AdminApi;
  definition: MetafieldDefinitionDTO | null;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [initialForm] = useState<DefinitionFormState>(() =>
    formFromDefinition(definition)
  );
  const [form, setForm] = useState<DefinitionFormState>(initialForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isEdit = definition !== null;
  const shape = typeShape(form.type);
  const dirty = isFormDirty(initialForm, form);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  function updateField<K extends keyof DefinitionFormState>(
    key: K,
    value: DefinitionFormState[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function requestClose() {
    if (saving) {
      return;
    }
    if (
      dirty &&
      !window.confirm(
        "Discard unsaved changes and close the definition editor?"
      )
    ) {
      return;
    }
    onClose();
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    requestClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) {
      return;
    }
    const namespace = form.namespace;
    const key = form.key;
    const name = form.name.trim();
    const description = form.description.trim();
    if (!namespace || !key || !name) {
      setError("Namespace, key, and name are required.");
      return;
    }
    if (
      namespace.length > 32 ||
      !IDENTIFIER_PATTERN.test(namespace) ||
      key.length > 32 ||
      !IDENTIFIER_PATTERN.test(key)
    ) {
      setError(
        "Namespace and key must start with a lowercase letter, use only lowercase letters, numbers, and underscores, and be at most 32 characters."
      );
      return;
    }
    if (name.length > 100) {
      setError("Name must be at most 100 characters.");
      return;
    }
    if (description.length > 500) {
      setError("Description must be at most 500 characters.");
      return;
    }
    const storefrontVisibility = supportsStorefrontPublic(form.ownerType)
      ? form.storefrontVisibility
      : "none";

    let validations: MetafieldValidations | null;
    try {
      validations = buildValidations(form);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid validations.");
      return;
    }

    setError(null);
    setSaving(true);
    try {
      if (definition) {
        const payload: UpdateMetafieldDefinitionRequest = {
          namespace,
          key,
          name,
          description: description || null,
          type: form.type,
          validations,
          storefrontVisibility,
        };
        await api.metafields.updateDefinition(definition.id, payload);
      } else {
        const payload: CreateMetafieldDefinitionRequest = {
          ownerType: form.ownerType,
          namespace,
          key,
          name,
          description: description || undefined,
          type: form.type,
          validations: validations ?? undefined,
          storefrontVisibility,
        };
        await api.metafields.createDefinition(payload);
      }
      await onSaved();
      onClose();
    } catch (cause) {
      try {
        await onSaved();
      } catch {
        // Keep the original save error when revalidation also fails.
      }
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          requestClose();
        }
      }}
      className="m-0 ml-auto h-dvh w-[min(30rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            {isEdit ? "Edit definition" : "New definition"}
          </h2>
          <p className="text-sm text-muted-foreground">
            Definitions describe typed values that can be attached to
            resources in this store.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="space-y-2">
            <Label htmlFor="metafield-owner-type">Owner type</Label>
            <select
              id="metafield-owner-type"
              value={form.ownerType}
              onChange={(event) => {
                const ownerType = event.target.value as MetafieldOwnerType;
                setForm((current) => ({
                  ...current,
                  ownerType,
                  storefrontVisibility: supportsStorefrontPublic(ownerType)
                    ? current.storefrontVisibility
                    : "none",
                }));
              }}
              disabled={isEdit || saving}
              className="h-9 w-full rounded-md border bg-transparent px-2 text-sm disabled:opacity-50"
            >
              {METAFIELD_OWNER_TYPES.map((ownerType) => (
                <option key={ownerType} value={ownerType}>
                  {OWNER_TYPE_LABELS[ownerType]}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="metafield-namespace">Namespace</Label>
              <Input
                id="metafield-namespace"
                value={form.namespace}
                onChange={(event) =>
                  updateField("namespace", event.target.value)
                }
                maxLength={32}
                pattern="[a-z][a-z0-9_]*"
                placeholder="specs"
                required
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="metafield-key">Key</Label>
              <Input
                id="metafield-key"
                value={form.key}
                onChange={(event) => updateField("key", event.target.value)}
                maxLength={32}
                pattern="[a-z][a-z0-9_]*"
                placeholder="material"
                required
                disabled={saving}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="metafield-name">Name</Label>
            <Input
              id="metafield-name"
              value={form.name}
              onChange={(event) => updateField("name", event.target.value)}
              maxLength={100}
              placeholder="Material"
              required
              disabled={saving}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="metafield-description">Description</Label>
            <textarea
              id="metafield-description"
              value={form.description}
              onChange={(event) =>
                updateField("description", event.target.value)
              }
              rows={2}
              maxLength={500}
              disabled={saving}
              className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="metafield-type">Type</Label>
              <select
                id="metafield-type"
                value={form.type}
                onChange={(event) =>
                  updateField("type", event.target.value as MetafieldType)
                }
                disabled={saving}
                className="h-9 w-full rounded-md border bg-transparent px-2 text-sm disabled:opacity-50"
              >
                {METAFIELD_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="metafield-visibility">Storefront visibility</Label>
              <select
                id="metafield-visibility"
                value={form.storefrontVisibility}
                onChange={(event) =>
                  updateField(
                    "storefrontVisibility",
                    event.target.value as MetafieldStorefrontVisibility
                  )
                }
                disabled={saving || !supportsStorefrontPublic(form.ownerType)}
                className="h-9 w-full rounded-md border bg-transparent px-2 text-sm disabled:opacity-50"
              >
                {supportsStorefrontPublic(form.ownerType) ? (
                  METAFIELD_STOREFRONT_VISIBILITIES.map((visibility) => (
                    <option key={visibility} value={visibility}>
                      {visibility === "public" ? "Public (storefront)" : "None"}
                    </option>
                  ))
                ) : (
                  <option value="none">None (never public)</option>
                )}
              </select>
            </div>
          </div>

          <fieldset className="space-y-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Validations</legend>
            {!shape.isText && !shape.isNumber && !shape.isList ? (
              <p className="text-xs text-muted-foreground">
                This type has no additional validation rules.
              </p>
            ) : (
              <>
                {shape.isText ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <Label htmlFor="metafield-min-length">Min length</Label>
                      <Input
                        id="metafield-min-length"
                        type="number"
                        min={0}
                        value={form.minLength}
                        onChange={(event) =>
                          updateField("minLength", event.target.value)
                        }
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="metafield-max-length">Max length</Label>
                      <Input
                        id="metafield-max-length"
                        type="number"
                        min={0}
                        value={form.maxLength}
                        onChange={(event) =>
                          updateField("maxLength", event.target.value)
                        }
                        disabled={saving}
                      />
                    </div>
                  </div>
                ) : null}
                {shape.isNumber ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <Label htmlFor="metafield-min">Min value</Label>
                      <Input
                        id="metafield-min"
                        type="number"
                        step="any"
                        value={form.min}
                        onChange={(event) =>
                          updateField("min", event.target.value)
                        }
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="metafield-max">Max value</Label>
                      <Input
                        id="metafield-max"
                        type="number"
                        step="any"
                        value={form.max}
                        onChange={(event) =>
                          updateField("max", event.target.value)
                        }
                        disabled={saving}
                      />
                    </div>
                  </div>
                ) : null}
                {shape.isList ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <Label htmlFor="metafield-min-items">Min items</Label>
                      <Input
                        id="metafield-min-items"
                        type="number"
                        min={0}
                        value={form.minItems}
                        onChange={(event) =>
                          updateField("minItems", event.target.value)
                        }
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="metafield-max-items">Max items</Label>
                      <Input
                        id="metafield-max-items"
                        type="number"
                        min={0}
                        value={form.maxItems}
                        onChange={(event) =>
                          updateField("maxItems", event.target.value)
                        }
                        disabled={saving}
                      />
                    </div>
                  </div>
                ) : null}
                {shape.isText ? (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="metafield-regex">Regex pattern</Label>
                      <Input
                        id="metafield-regex"
                        value={form.regex}
                        onChange={(event) =>
                          updateField("regex", event.target.value)
                        }
                        placeholder="^[a-z0-9-]+$"
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="metafield-choices">
                        Allowed choices
                      </Label>
                      <Input
                        id="metafield-choices"
                        value={form.choices}
                        onChange={(event) =>
                          updateField("choices", event.target.value)
                        }
                        placeholder="red, blue, green"
                        disabled={saving}
                      />
                      <p className="text-xs text-muted-foreground">
                        Comma-separated. Leave empty to allow any value.
                      </p>
                    </div>
                  </>
                ) : null}
              </>
            )}
          </fieldset>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t p-5">
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving
              ? "Saving…"
              : isEdit
                ? "Save changes"
                : "Create definition"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
