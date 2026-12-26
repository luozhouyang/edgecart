import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { SelectField } from "@/components/common/select-field";
import type {
  AdminFormBlock,
  AdminFormField,
  AdminFormValues,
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
): { ok: true; payload: AdminFormValues } | { ok: false; error: string } {
  const payload: AdminFormValues = {};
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
          <Checkbox
            id={id}
            checked={value === true}
            onCheckedChange={(checked) => onValue(checked)}
            disabled={disabled}
            className="mt-0.5"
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
            {field.options.map((option, index) => {
              const optionId = `${id}-${index}`;
              return (
                <div
                  key={option.value}
                  className="inline-flex items-center gap-1.5 text-sm"
                >
                  <Checkbox
                    id={optionId}
                    checked={selected.includes(option.value)}
                    onCheckedChange={(checked) => {
                      onValue(
                        checked
                          ? [...selected, option.value]
                          : selected.filter((entry) => entry !== option.value)
                      );
                    }}
                    disabled={disabled}
                  />
                  <Label htmlFor={optionId} className="font-normal">
                    {option.label}
                  </Label>
                </div>
              );
            })}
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
          <RadioGroup
            name={id}
            value={typeof value === "string" ? value : ""}
            onValueChange={(next) => onValue(next)}
            disabled={disabled}
            className="flex flex-wrap gap-3"
          >
            {field.options.map((option, index) => {
              const optionId = `${id}-${index}`;
              return (
                <div
                  key={option.value}
                  className="inline-flex items-center gap-1.5 text-sm"
                >
                  <RadioGroupItem
                    id={optionId}
                    value={option.value}
                    disabled={disabled}
                  />
                  <Label htmlFor={optionId} className="font-normal">
                    {option.label}
                  </Label>
                </div>
              );
            })}
          </RadioGroup>
        </fieldset>
      );
    case "select":
      return (
        <div className="space-y-1.5">
          {label}
          <SelectField
            id={id}
            value={typeof value === "string" ? value : ""}
            onValueChange={(next) => onValue(next)}
            options={[
              { value: "", label: "Select…", disabled: field.required },
              ...field.options.map((option) => ({
                value: option.value,
                label: option.label,
              })),
            ]}
            placeholder="Select…"
            disabled={disabled}
            required={field.required}
          />
        </div>
      );
    case "combobox":
      return (
        <div className="space-y-1.5">
          {label}
          <Input
            id={id}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onValue(event.target.value)}
            placeholder={field.placeholder}
            disabled={disabled}
            required={field.required}
          />
          {field.options.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {field.options.map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => onValue(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      );
    case "text_input":
      return (
        <div className="space-y-1.5">
          {label}
          {field.multiline ? (
            <Textarea
              id={id}
              value={typeof value === "string" ? value : ""}
              onChange={(event) => onValue(event.target.value)}
              placeholder={field.placeholder}
              disabled={disabled}
              required={field.required}
              rows={4}
              className="resize-y"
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
  onSubmit: (values: AdminFormValues) => void;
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
