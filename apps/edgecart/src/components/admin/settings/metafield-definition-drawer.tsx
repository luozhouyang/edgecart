import { useConfirm } from "@/components/common/confirm-dialog";
import { SelectField } from "@/components/common/select-field";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { adminErrorMessage, type AdminApi } from "@/lib/admin/api";
import { isFormDirty } from "@/lib/admin/form-dirty";
import {
  METAFIELD_OWNER_TYPES,
  METAFIELD_STOREFRONT_VISIBILITIES,
  METAFIELD_TYPES,
  type CreateMetafieldDefinitionRequest,
  type MetafieldDefinitionDTO,
  type MetafieldOwnerType,
  type MetafieldStorefrontVisibility,
  type MetafieldType,
  type MetafieldValidations,
  type UpdateMetafieldDefinitionRequest,
} from "@edgecart/contract";
import { useState, type CSSProperties, type FormEvent } from "react";

export const OWNER_TYPE_LABELS: Record<MetafieldOwnerType, string> = {
  product: "Products",
  product_variant: "Product variants",
  collection: "Collections",
  category: "Categories",
  customer: "Customers",
  order: "Orders",
  store: "Store",
};


export const TYPE_LABELS: Record<MetafieldType, string> = {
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


const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const PUBLIC_OWNER_TYPES: readonly MetafieldOwnerType[] = [
  "product",
  "product_variant",
  "collection",
  "category",
];

export function supportsStorefrontPublic(ownerType: MetafieldOwnerType): boolean {
  return PUBLIC_OWNER_TYPES.includes(ownerType);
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

export function MetafieldDefinitionDialog({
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
  const confirm = useConfirm();
  const [initialForm] = useState<DefinitionFormState>(() =>
    formFromDefinition(definition)
  );
  const [form, setForm] = useState<DefinitionFormState>(initialForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isEdit = definition !== null;
  const shape = typeShape(form.type);
  const dirty = isFormDirty(initialForm, form);

  function updateField<K extends keyof DefinitionFormState>(
    key: K,
    value: DefinitionFormState[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function requestClose() {
    if (saving) {
      return;
    }
    if (dirty) {
      const confirmed = await confirm({
        title: "Discard changes?",
        description:
          "Discard unsaved changes and close the definition editor?",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    onClose();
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
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open) => {
        if (!open) {
          void requestClose();
        }
      }}
    >
      <DrawerContent
        className="rounded-none"
        style={
          { "--drawer-content-width": "min(30rem, 100vw)" } as CSSProperties
        }
      >
      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <DrawerHeader className="space-y-1 border-b p-5">
          <DrawerTitle className="text-lg font-semibold">
            {isEdit ? "Edit definition" : "New definition"}
          </DrawerTitle>
          <DrawerDescription>
            Definitions describe typed values that can be attached to
            resources in this store.
          </DrawerDescription>
        </DrawerHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <div className="space-y-2">
            <Label htmlFor="metafield-owner-type">Owner type</Label>
            <SelectField
              id="metafield-owner-type"
              value={form.ownerType}
              onValueChange={(next) => {
                const ownerType = next as MetafieldOwnerType;
                setForm((current) => ({
                  ...current,
                  ownerType,
                  storefrontVisibility: supportsStorefrontPublic(ownerType)
                    ? current.storefrontVisibility
                    : "none",
                }));
              }}
              options={METAFIELD_OWNER_TYPES.map((ownerType) => ({
                value: ownerType,
                label: OWNER_TYPE_LABELS[ownerType],
              }))}
              disabled={isEdit || saving}
            />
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
            <Textarea
              id="metafield-description"
              value={form.description}
              onChange={(event) =>
                updateField("description", event.target.value)
              }
              rows={2}
              maxLength={500}
              disabled={saving}
              className="resize-y"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="metafield-type">Type</Label>
              <SelectField
                id="metafield-type"
                value={form.type}
                onValueChange={(next) =>
                  updateField("type", next as MetafieldType)
                }
                options={METAFIELD_TYPES.map((type) => ({
                  value: type,
                  label: TYPE_LABELS[type],
                }))}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="metafield-visibility">Storefront visibility</Label>
              <SelectField
                id="metafield-visibility"
                value={form.storefrontVisibility}
                onValueChange={(next) =>
                  updateField(
                    "storefrontVisibility",
                    next as MetafieldStorefrontVisibility
                  )
                }
                options={
                  supportsStorefrontPublic(form.ownerType)
                    ? METAFIELD_STOREFRONT_VISIBILITIES.map((visibility) => ({
                        value: visibility,
                        label:
                          visibility === "public"
                            ? "Public (storefront)"
                            : "None",
                      }))
                    : [{ value: "none", label: "None (never public)" }]
                }
                disabled={saving || !supportsStorefrontPublic(form.ownerType)}
              />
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

        <DrawerFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-none border-t bg-transparent p-5">
          <Button
            type="button"
            variant="outline"
            onClick={() => void requestClose()}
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
        </DrawerFooter>
      </form>
      </DrawerContent>
    </Drawer>
  );
}
