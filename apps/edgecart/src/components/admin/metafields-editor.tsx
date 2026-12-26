import { SelectField } from "@/components/common/select-field";
import { Alert } from "@/components/ui/alert";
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
import { Textarea } from "@/components/ui/textarea";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  applyMetafieldValueRemoval,
  buildMetafieldDeletePlan,
  buildMetafieldFormState,
  buildMetafieldUpsertPlan,
  hasMetafieldChanges,
  indexMetafieldValuesByDefinition,
  removeMetafieldValue,
  type MetafieldFormDraft,
} from "@/lib/admin/metafield-form";
import type {
  MetafieldDefinitionDTO,
  MetafieldDefinitionListResponse,
  MetafieldDTO,
  MetafieldOwnerType,
} from "@edgecart/contract";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import useSWR from "swr";

const DEFINITIONS_LIMIT = 100;

const OWNER_TYPE_LABELS: Record<MetafieldOwnerType, string> = {
  product: "products",
  product_variant: "product variants",
  collection: "collections",
  category: "categories",
  customer: "customers",
  order: "orders",
  store: "the store",
};

const PUBLIC_OWNER_TYPES: readonly MetafieldOwnerType[] = [
  "product",
  "product_variant",
  "collection",
  "category",
];

function constraintHint(definition: MetafieldDefinitionDTO): string | null {
  const validations = definition.validations;
  if (!validations) return null;
  const parts: string[] = [];

  if (
    validations.minLength !== undefined &&
    validations.maxLength !== undefined
  ) {
    parts.push(
      `${validations.minLength}–${validations.maxLength} characters`
    );
  } else if (validations.minLength !== undefined) {
    parts.push(`At least ${validations.minLength} characters`);
  } else if (validations.maxLength !== undefined) {
    parts.push(`At most ${validations.maxLength} characters`);
  }

  if (validations.min !== undefined && validations.max !== undefined) {
    parts.push(`Between ${validations.min} and ${validations.max}`);
  } else if (validations.min !== undefined) {
    parts.push(`At least ${validations.min}`);
  } else if (validations.max !== undefined) {
    parts.push(`At most ${validations.max}`);
  }

  if (
    validations.minItems !== undefined &&
    validations.maxItems !== undefined
  ) {
    parts.push(`${validations.minItems}–${validations.maxItems} items`);
  } else if (validations.minItems !== undefined) {
    parts.push(`At least ${validations.minItems} items`);
  } else if (validations.maxItems !== undefined) {
    parts.push(`At most ${validations.maxItems} items`);
  }

  if (validations.choices && validations.choices.length > 0) {
    parts.push(`Choices: ${validations.choices.join(", ")}`);
  }

  return parts.length > 0 ? parts.join(" · ") : null;
}

function MetafieldsSection({
  children,
  className,
  onKeyDown,
}: {
  children: ReactNode;
  className?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
}) {
  return (
    <Card
      className={cn("gap-4 p-5", className)}
      onKeyDown={onKeyDown}
    >
      <CardHeader className="gap-1 p-0">
        <CardTitle>Metafields</CardTitle>
        <CardDescription className="text-xs">
          Custom data for this record. Only changed values are saved; use
          Remove value to delete a stored metafield.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">{children}</CardContent>
    </Card>
  );
}

export function MetafieldsEditor({
  ownerType,
  ownerId,
  className,
  onDirtyChange,
  onSavingChange,
  resetKey,
}: {
  ownerType: MetafieldOwnerType;
  ownerId: string;
  className?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  /** Increment to discard unsaved edits and restore the last saved values. */
  resetKey?: number;
}) {
  const { storeId, api } = useAdminApi();
  const baseId = useId();
  // Unmatched form attributes detach controls from any enclosing form (for
  // example the customer edit drawer) so native validation on those controls
  // cannot block the enclosing form's submit handler.
  const detachedFormId = `${baseId}-detached-metafields-form`;
  const dirtyRef = useRef(false);
  const resetKeyRef = useRef(resetKey);

  const definitionsKey =
    storeId && api
      ? (["admin-metafield-definitions", storeId, ownerType] as const)
      : null;
  const valuesKey =
    storeId && api && ownerId
      ? (["admin-metafields", storeId, ownerType, ownerId] as const)
      : null;

  const {
    data: definitionsData,
    error: definitionsError,
    mutate: mutateDefinitions,
  } = useSWR<MetafieldDefinitionListResponse>(
    definitionsKey,
    () =>
      api!.metafields.listDefinitions({
        ownerType,
        limit: DEFINITIONS_LIMIT,
        order: "name",
      }),
    { revalidateOnFocus: false, revalidateOnReconnect: false }
  );

  const {
    data: valuesData,
    error: valuesError,
    mutate: mutateValues,
  } = useSWR<MetafieldDTO[]>(
    valuesKey,
    () => api!.metafields.listValues({ ownerType, ownerId }),
    { revalidateOnFocus: false, revalidateOnReconnect: false }
  );

  const [initialDraft, setInitialDraft] = useState<MetafieldFormDraft | null>(
    null
  );
  const [draft, setDraft] = useState<MetafieldFormDraft | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const busy = saving || removingId !== null;

  useEffect(() => {
    dirtyRef.current = false;
    setInitialDraft(null);
    setDraft(null);
    setFieldErrors({});
    setServerError(null);
    setSavedMessage(null);
    setRemovingId(null);
  }, [ownerType, ownerId]);

  useEffect(() => {
    if (!definitionsData || !valuesData) return;
    // Revalidation must not discard unsaved edits.
    if (dirtyRef.current) return;
    const next = buildMetafieldFormState(
      definitionsData.metafieldDefinitions,
      valuesData
    );
    setInitialDraft(next);
    setDraft(next);
    setFieldErrors({});
  }, [definitionsData, valuesData]);

  useEffect(() => {
    if (resetKey === undefined || resetKeyRef.current === resetKey) return;
    resetKeyRef.current = resetKey;
    dirtyRef.current = false;
    setDraft(initialDraft);
    setFieldErrors({});
    setServerError(null);
    setSavedMessage(null);
    onDirtyChange?.(false);
  }, [resetKey, initialDraft, onDirtyChange]);

  const definitions = definitionsData?.metafieldDefinitions ?? [];
  const storedValuesByDefinition = useMemo(
    () => indexMetafieldValuesByDefinition(valuesData ?? []),
    [valuesData]
  );

  const changed = useMemo(() => {
    if (!initialDraft || !draft) return false;
    return hasMetafieldChanges(definitions, initialDraft, draft);
  }, [definitions, initialDraft, draft]);

  useEffect(() => {
    onDirtyChange?.(changed);
  }, [changed, onDirtyChange]);

  useEffect(() => {
    onSavingChange?.(busy);
  }, [busy, onSavingChange]);

  if (!storeId || !api) {
    return null;
  }

  if (!definitionsData && !definitionsError) {
    return (
      <MetafieldsSection className={className}>
        <div
          aria-label="Loading metafields"
          className="h-20 animate-pulse rounded-md bg-muted"
        />
      </MetafieldsSection>
    );
  }

  if (definitionsError) {
    return (
      <MetafieldsSection className={className}>
        <Alert
          variant="destructive"
          className="border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          Metafield definitions could not be loaded:{" "}
          {adminErrorMessage(definitionsError)}
        </Alert>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void mutateDefinitions()}
        >
          Retry
        </Button>
      </MetafieldsSection>
    );
  }

  if (definitions.length === 0) {
    return (
      <MetafieldsSection className={className}>
        <p className="text-sm text-muted-foreground">
          No metafield definitions for{" "}
          {OWNER_TYPE_LABELS[ownerType] ?? ownerType} yet.{" "}
          <Link
            to="/admin/settings/custom-data"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Define them in Settings → Custom data
          </Link>
          .
        </p>
      </MetafieldsSection>
    );
  }

  if (valuesError) {
    return (
      <MetafieldsSection className={className}>
        <Alert
          variant="destructive"
          className="border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          Metafield values could not be loaded:{" "}
          {adminErrorMessage(valuesError)}
        </Alert>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void mutateValues()}
        >
          Retry
        </Button>
      </MetafieldsSection>
    );
  }

  if (!valuesData || !initialDraft || !draft) {
    return (
      <MetafieldsSection className={className}>
        <div
          aria-label="Loading metafield values"
          className="h-20 animate-pulse rounded-md bg-muted"
        />
      </MetafieldsSection>
    );
  }

  const definitionsTruncated =
    (definitionsData?.count ?? definitions.length) > definitions.length;

  function updateField(definitionId: string, value: string) {
    dirtyRef.current = true;
    setDraft((current) =>
      current ? { ...current, [definitionId]: value } : current
    );
    setFieldErrors((current) => {
      if (!(definitionId in current)) return current;
      const next = { ...current };
      delete next[definitionId];
      return next;
    });
    setSavedMessage(null);
    setServerError(null);
  }

  function fieldId(definitionId: string): string {
    return `${baseId}-${definitionId}`;
  }

  function renderControl(definition: MetafieldDefinitionDTO) {
    const id = fieldId(definition.id);
    const value = draft?.[definition.id] ?? "";
    const validations = definition.validations ?? {};
    const disabled = busy;
    const inputClass = "h-9 text-sm";
    const textareaClass = "field-sizing-fixed min-h-0 text-sm";
    const onChange = (next: string) => updateField(definition.id, next);
    const describedBy = fieldErrors[definition.id]
      ? `${id}-error`
      : undefined;

    if (definition.type.startsWith("list.")) {
      const itemType = definition.type.slice(5);
      const isTextList = itemType === "single_line_text";
      return (
        <Textarea
          id={id}
          form={detachedFormId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={isTextList ? 3 : 2}
          disabled={disabled}
          spellCheck={false}
          placeholder={
            isTextList
              ? "One item per line"
              : "Comma or newline separated values"
          }
          aria-describedby={describedBy}
          className={textareaClass}
        />
      );
    }

    switch (definition.type) {
      case "single_line_text":
        return (
          <Input
            id={id}
            form={detachedFormId}
            type="text"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            maxLength={validations.maxLength}
            disabled={disabled}
            aria-describedby={describedBy}
            className={inputClass}
          />
        );
      case "multi_line_text":
        return (
          <Textarea
            id={id}
            form={detachedFormId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            rows={4}
            maxLength={validations.maxLength}
            disabled={disabled}
            aria-describedby={describedBy}
            className={textareaClass}
          />
        );
      case "integer":
        return (
          <Input
            id={id}
            form={detachedFormId}
            type="number"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            step={1}
            min={validations.min}
            max={validations.max}
            inputMode="numeric"
            disabled={disabled}
            aria-describedby={describedBy}
            className={inputClass}
          />
        );
      case "decimal":
        return (
          <Input
            id={id}
            form={detachedFormId}
            type="number"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            step="any"
            min={validations.min}
            max={validations.max}
            inputMode="decimal"
            disabled={disabled}
            aria-describedby={describedBy}
            className={inputClass}
          />
        );
      case "boolean": {
        const hasStoredValue = storedValuesByDefinition.has(definition.id);
        return (
          <SelectField
            id={id}
            value={value}
            onValueChange={onChange}
            disabled={disabled}
            aria-describedby={describedBy}
            className={inputClass}
            options={[
              ...(!hasStoredValue
                ? [{ value: "", label: "Not set" }]
                : []),
              { value: "true", label: "True" },
              { value: "false", label: "False" },
            ]}
          />
        );
      }
      case "date":
        return (
          <Input
            id={id}
            form={detachedFormId}
            type="date"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            disabled={disabled}
            aria-describedby={describedBy}
            className={inputClass}
          />
        );
      case "date_time":
        return (
          <Input
            id={id}
            form={detachedFormId}
            type="datetime-local"
            step={1}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            disabled={disabled}
            aria-describedby={describedBy}
            className={inputClass}
          />
        );
      case "url":
        return (
          <Input
            id={id}
            form={detachedFormId}
            type="url"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder="https://example.com"
            disabled={disabled}
            aria-describedby={describedBy}
            className={inputClass}
          />
        );
      case "json":
        return (
          <Textarea
            id={id}
            form={detachedFormId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            rows={5}
            spellCheck={false}
            placeholder={'{"key": "value"}'}
            disabled={disabled}
            aria-describedby={describedBy}
            className={cn(textareaClass, "font-mono text-xs")}
          />
        );
      default:
        return null;
    }
  }

  async function handleSave() {
    if (!api || !initialDraft || !draft || busy) return;
    setServerError(null);
    setSavedMessage(null);

    const plan = buildMetafieldUpsertPlan(definitions, initialDraft, draft);
    if (Object.keys(plan.errors).length > 0) {
      setFieldErrors(plan.errors);
      return;
    }
    setFieldErrors({});
    if (plan.values.length === 0) {
      setSavedMessage("No changes to save.");
      return;
    }

    setSaving(true);
    try {
      const savedValues = await api.metafields.upsertValues({
        ownerType,
        ownerId,
        values: plan.values,
      });
      const next = buildMetafieldFormState(definitions, savedValues);
      dirtyRef.current = false;
      onDirtyChange?.(false);
      setInitialDraft(next);
      setDraft(next);
      setFieldErrors({});
      setSavedMessage("Metafields saved.");
      await mutateValues(savedValues, { revalidate: false });
      const results = await Promise.allSettled([
        mutateValues(),
        mutateDefinitions(),
      ]);
      const failure = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected"
      );
      if (failure) {
        setServerError(
          `Metafields saved, but refreshing data failed: ${adminErrorMessage(
            failure.reason
          )}`
        );
      }
    } catch (cause) {
      setServerError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveValue(definition: MetafieldDefinitionDTO) {
    if (!api || busy) return;
    const deletePlan = buildMetafieldDeletePlan(
      definition,
      valuesData ?? []
    );
    if (!deletePlan.ok) {
      setServerError(deletePlan.message);
      return;
    }

    setRemovingId(definition.id);
    setServerError(null);
    setSavedMessage(null);
    try {
      await api.metafields.deleteValue(deletePlan.valueId);
      const remainingValues = removeMetafieldValue(
        valuesData ?? [],
        deletePlan.valueId
      );
      if (initialDraft && draft) {
        const nextState = applyMetafieldValueRemoval(
          definitions,
          draft,
          remainingValues,
          definition.id
        );
        dirtyRef.current = nextState.dirty;
        setInitialDraft(nextState.initialDraft);
        setDraft(nextState.draft);
      }
      setFieldErrors((current) => {
        if (!(definition.id in current)) return current;
        const next = { ...current };
        delete next[definition.id];
        return next;
      });
      setSavedMessage("Value removed.");
      await mutateValues(remainingValues, { revalidate: false });
      const results = await Promise.allSettled([
        mutateValues(),
        mutateDefinitions(),
      ]);
      const failure = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected"
      );
      if (failure) {
        setServerError(
          `Value removed, but refreshing data failed: ${adminErrorMessage(
            failure.reason
          )}`
        );
      }
    } catch (cause) {
      setServerError(adminErrorMessage(cause));
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <MetafieldsSection
      className={className}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        const target = event.target as HTMLElement;
        if (target.tagName === "INPUT" || target.tagName === "SELECT") {
          // This editor is embedded inside other forms (customer drawer);
          // Enter should not submit the surrounding form.
          event.preventDefault();
        }
      }}
    >
      {definitionsTruncated ? (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Showing {definitions.length} of {definitionsData?.count ?? 0}{" "}
          metafield definitions; additional definitions are not shown here.{" "}
          <Link
            to="/admin/settings/custom-data"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Manage all definitions in Settings → Custom data
          </Link>
          .
        </p>
      ) : null}

      <div className="space-y-4">
        {definitions.map((definition) => {
          const id = fieldId(definition.id);
          const hint = constraintHint(definition);
          const fieldError = fieldErrors[definition.id];
          const isPublic =
            PUBLIC_OWNER_TYPES.includes(ownerType) &&
            definition.storefrontVisibility === "public";
          const storedValue = storedValuesByDefinition.get(definition.id);
          return (
            <div key={definition.id} className="space-y-1.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <Label
                    htmlFor={id}
                    className="block text-sm font-medium leading-normal"
                  >
                    {definition.name}
                  </Label>
                  <p className="font-mono text-xs text-muted-foreground">
                    {definition.namespace}.{definition.key}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {storedValue ? (
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      onClick={() => void handleRemoveValue(definition)}
                      disabled={busy}
                      aria-label={`Remove ${definition.name} value`}
                      className="h-auto px-0 text-xs text-destructive disabled:opacity-50"
                    >
                      {removingId === definition.id
                        ? "Removing…"
                        : "Remove value"}
                    </Button>
                  ) : null}
                  <Badge
                    variant="outline"
                    title={
                      isPublic
                        ? "Visible to the storefront"
                        : "Not exposed to the storefront"
                    }
                    className={
                      isPublic
                        ? "shrink-0 border-emerald-500/30 bg-emerald-500/10 px-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                        : "shrink-0 px-2 text-[11px] font-medium text-muted-foreground"
                    }
                  >
                    {isPublic ? "Public" : "Private"}
                  </Badge>
                </div>
              </div>
              {definition.description ? (
                <p className="text-xs text-muted-foreground">
                  {definition.description}
                </p>
              ) : null}
              {renderControl(definition)}
              {hint ? (
                <p className="text-xs text-muted-foreground">{hint}</p>
              ) : null}
              {fieldError ? (
                <p
                  id={`${id}-error`}
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {fieldError}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      {serverError ? (
        <Alert
          variant="destructive"
          className="border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          {serverError}
        </Alert>
      ) : null}

      <div className="flex items-center justify-end gap-3">
        {savedMessage ? (
          <span
            role="status"
            className="text-xs text-emerald-700 dark:text-emerald-300"
          >
            {savedMessage}
          </span>
        ) : null}
        <Button
          type="button"
          size="sm"
          onClick={() => void handleSave()}
          disabled={busy || !changed}
        >
          {saving ? "Saving…" : "Save metafields"}
        </Button>
      </div>
    </MetafieldsSection>
  );
}

export default MetafieldsEditor;