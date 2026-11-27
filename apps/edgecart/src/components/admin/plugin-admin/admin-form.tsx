import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  AdminFormBlock,
  AdminFormField,
} from "@edgecart/plugin-blocks";
import { useEffect, useId, useMemo, useState } from "react";

type FormValue = string | boolean | string[];

function initialValue(field: AdminFormField): FormValue {
  switch (field.type) {
    case "toggle":
      return field.initial_value === true;
    case "checkbox":
      return Array.isArray(field.initial_value) ? [...field.initial_value] : [];
    case "number_input":
      return field.initial_value === undefined
        ? ""
        : String(field.initial_value);
    case "secret_input":
      return "";
    default:
      return field.initial_value === undefined ? "" : String(field.initial_value);
  }
}

function initialValues(block: AdminFormBlock): Record<string, FormValue> {
  return Object.fromEntries(
    block.fields.map((field) => [field.action_id, initialValue(field)])
  );
}

function fieldVisible(
  field: AdminFormField,
  values: Record<string, FormValue>
): boolean {
  if (!field.condition) return true;
  const current = values[field.condition.field];
  const equals = JSON.stringify(current) === JSON.stringify(field.condition.eq);
  if ("eq" in field.condition) {
    return equals;
  }
  return JSON.stringify(current) !== JSON.stringify(field.condition.neq);
}

function validate(
  block: AdminFormBlock,
  values: Record<string, FormValue>
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const payload: Record<string, unknown> = {};
  const visible = block.fields.filter((field) => fieldVisible(field, values));
  for (const field of visible) {
    const value = values[field.action_id];

    if (field.type === "toggle") {
      payload[field.action_id] = value === true;
      continue;
    }

    if (field.type === "checkbox") {
      const selected = Array.isArray(value) ? value : [];
      if (field.required && selected.length === 0) {
        return { ok: false, error: `${field.label} is required.` };
      }
      payload[field.action_id] = selected;
      continue;
    }

    const raw = typeof value === "string" ? value : "";

    if (field.type === "secret_input") {
      if (raw.length === 0) {
        if (field.required && field.has_value !== true) {
          return { ok: false, error: `${field.label} is required.` };
        }
        continue;
      }
      if (raw.length > 4_000) {
        return { ok: false, error: `${field.label} is too long.` };
      }
      payload[field.action_id] = raw;
      continue;
    }

    if (field.type === "number_input") {
      if (raw.trim() === "") {
        if (field.required) {
          return { ok: false, error: `${field.label} is required.` };
        }
        continue;
      }
      const numeric = Number(raw);
      if (!Number.isFinite(numeric)) {
        return { ok: false, error: `${field.label} must be a number.` };
      }
      if (field.min !== undefined && numeric < field.min) {
        return { ok: false, error: `${field.label} must be at least ${field.min}.` };
      }
      if (field.max !== undefined && numeric > field.max) {
        return { ok: false, error: `${field.label} must be at most ${field.max}.` };
      }
      payload[field.action_id] = numeric;
      continue;
    }

    if (field.required && raw.trim() === "") {
      return { ok: false, error: `${field.label} is required.` };
    }
    if (raw.length > 4_000) {
      return { ok: false, error: `${field.label} is too long.` };
    }
    payload[field.action_id] = raw;
  }
  return { ok: true, payload };
}

function FieldView({
  field,
  value,
  disabled,
  onValue,
}: {
  field: AdminFormField;
  value: FormValue;
  disabled: boolean;
  onValue: (value: FormValue) => void;
}) {
  const id = useId();
  const help = field.type === "toggle" ? field.description : undefined;
  const label = (
    <Label htmlFor={id}>
      {field.label}
      {field.required && (
        <span className="ml-1 text-destructive" aria-hidden="true">
          *
        </span>
      )}
    </Label>
  );

  switch (field.type) {
    case "toggle":
      return (
        <div className="flex items-start gap-2">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            onChange={(event) => onValue(event.target.checked)}
            disabled={disabled}
            className="mt-0.5 h-4 w-4 rounded border-input accent-foreground"
          />
          <div className="space-y-1">
            {label}
            {help && <p className="text-xs text-muted-foreground">{help}</p>}
          </div>
        </div>
      );
    case "checkbox": {
      const selected = Array.isArray(value) ? value : [];
      return (
        <fieldset className="space-y-1.5" disabled={disabled}>
          <legend className="text-sm font-medium">
            {field.label}
            {field.required && (
              <span className="ml-1 text-destructive" aria-hidden="true">
                *
              </span>
            )}
          </legend>
          <div className="flex flex-wrap gap-3">
            {field.options.map((option) => (
              <label
                key={option.value}
                className="inline-flex items-center gap-1.5 text-sm"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(option.value)}
                  onChange={(event) => {
                    onValue(
                      event.target.checked
                        ? [...selected, option.value]
                        : selected.filter((entry) => entry !== option.value)
                    );
                  }}
                  disabled={disabled}
                  className="h-4 w-4 rounded border-input accent-foreground"
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "radio":
      return (
        <fieldset className="space-y-1.5" disabled={disabled}>
          <legend className="text-sm font-medium">
            {field.label}
            {field.required && (
              <span className="ml-1 text-destructive" aria-hidden="true">
                *
              </span>
            )}
          </legend>
          <div className="flex flex-wrap gap-3">
            {field.options.map((option) => (
              <label
                key={option.value}
                className="inline-flex items-center gap-1.5 text-sm"
              >
                <input
                  type="radio"
                  name={id}
                  checked={value === option.value}
                  onChange={() => onValue(option.value)}
                  disabled={disabled}
                  className="h-4 w-4 border-input accent-foreground"
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
      );
    case "select":
      return (
        <div className="space-y-1.5">
          {label}
          <select
            id={id}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onValue(event.target.value)}
            disabled={disabled}
            required={field.required}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="" disabled={field.required}>
              Select…
            </option>
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      );
    case "combobox": {
      const listId = `${id}-options`;
      return (
        <div className="space-y-1.5">
          {label}
          <Input
            id={id}
            list={listId}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onValue(event.target.value)}
            placeholder={field.placeholder}
            disabled={disabled}
            required={field.required}
          />
          <datalist id={listId}>
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </datalist>
        </div>
      );
    }
    case "text_input":
      return (
        <div className="space-y-1.5">
          {label}
          {field.multiline ? (
            <textarea
              id={id}
              value={typeof value === "string" ? value : ""}
              onChange={(event) => onValue(event.target.value)}
              placeholder={field.placeholder}
              disabled={disabled}
              required={field.required}
              rows={4}
              className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            />
          ) : (
            <Input
              id={id}
              value={typeof value === "string" ? value : ""}
              onChange={(event) => onValue(event.target.value)}
              placeholder={field.placeholder}
              disabled={disabled}
              required={field.required}
            />
          )}
        </div>
      );
    case "number_input":
      return (
        <div className="space-y-1.5">
          {label}
          <Input
            id={id}
            type="number"
            inputMode="decimal"
            min={field.min}
            max={field.max}
            step="any"
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onValue(event.target.value)}
            disabled={disabled}
            required={field.required}
          />
        </div>
      );
    case "secret_input":
      return (
        <div className="space-y-1.5">
          {label}
          <Input
            id={id}
            type="password"
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onValue(event.target.value)}
            placeholder={
              field.has_value
                ? "Leave blank to keep the current value"
                : field.placeholder
            }
            autoComplete="new-password"
            disabled={disabled}
            required={field.required && field.has_value !== true}
          />
          {field.has_value && (
            <p className="text-xs text-muted-foreground">
              A value is already configured. It is never sent to the browser.
            </p>
          )}
        </div>
      );
    case "date_input":
      return (
        <div className="space-y-1.5">
          {label}
          <Input
            id={id}
            type="date"
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onValue(event.target.value)}
            placeholder={field.placeholder}
            disabled={disabled}
            required={field.required}
          />
        </div>
      );
  }
}

export function AdminFormView({
  block,
  disabled,
  onSubmit,
}: {
  block: AdminFormBlock;
  disabled: boolean;
  onSubmit: (values: Record<string, unknown>) => void;
}) {
  const signature = useMemo(
    () => JSON.stringify(block.fields),
    [block.fields]
  );
  const [values, setValues] = useState<Record<string, FormValue>>(() =>
    initialValues(block)
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setValues(initialValues(block));
    setError(null);
  }, [signature]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = validate(block, values);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    onSubmit(result.payload);
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {block.fields.map((field) => {
        if (!fieldVisible(field, values)) return null;
        return (
          <FieldView
            key={field.action_id}
            field={field}
            value={values[field.action_id] ?? initialValue(field)}
            disabled={disabled}
            onValue={(value) => {
              setError(null);
              setValues((current) => ({
                ...current,
                [field.action_id]: value,
              }));
            }}
          />
        );
      })}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" size="sm" disabled={disabled}>
        {block.submit.label}
      </Button>
    </form>
  );
}
