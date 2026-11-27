import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import type { StorefrontPluginFormResponse } from "@/lib/storefront/plugin-ui";
import type { FormBlock, FormField } from "@edgecart/plugin-blocks";
import { useState, type FormEvent } from "react";

type FieldValue = string | boolean;

function initialValues(fields: FormField[]): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const field of fields) {
    values[field.name] = field.type === "checkbox" ? false : "";
  }
  return values;
}

const fieldClass =
  "h-10 w-full rounded-lg border bg-transparent px-3 text-sm disabled:opacity-50";
const labelClass = "text-sm font-medium";
const hintClass = "text-xs text-muted-foreground";

/**
 * Renders a manifest-declared form and submits only the declared fields. All
 * text is rendered as React text nodes, never HTML.
 */
export function PluginForm({
  installId,
  block,
}: {
  installId: string;
  block: FormBlock;
}) {
  const { request } = useStorefront();
  const [values, setValues] = useState<Record<string, FieldValue>>(() =>
    initialValues(block.fields)
  );
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");

  function setValue(name: string, value: FieldValue) {
    setValues((current) => ({ ...current, [name]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A host page may render this form inside another form (or a future
    // slot may); never let the plugin submission advance host UI.
    event.stopPropagation();
    if (submitting) return;

    const payload: Record<string, string | number | boolean> = {};
    for (const field of block.fields) {
      const raw = values[field.name];
      if (field.type === "checkbox") {
        payload[field.name] = raw === true;
        continue;
      }
      const text = typeof raw === "string" ? raw : "";
      if (text.trim().length === 0) {
        // Empty optional fields are omitted; required ones are caught by the
        // browser and re-validated by the server.
        continue;
      }
      if (field.type === "number") {
        const parsed = Number(text);
        if (!Number.isFinite(parsed)) {
          setError(`${field.label} must be a number`);
          return;
        }
        payload[field.name] = parsed;
        continue;
      }
      payload[field.name] = text;
    }

    setSubmitting(true);
    setError("");
    try {
      await request<StorefrontPluginFormResponse>(
        `/store/plugins/forms/${encodeURIComponent(installId)}/${encodeURIComponent(
          block.formId
        )}`,
        { body: { values: payload } }
      );
      setSuccess(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (success) {
    return (
      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-800 dark:text-emerald-200">
        {block.successMessage ?? "Thanks, your response was submitted."}
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-xl border p-4"
      data-plugin-form={block.formId}
    >
      {(block.title || block.description) && (
        <div className="space-y-1">
          {block.title && (
            <h3 className="text-base font-semibold">{block.title}</h3>
          )}
          {block.description && (
            <p className="text-sm text-muted-foreground">
              {block.description}
            </p>
          )}
        </div>
      )}

      {block.fields.map((field) => {
        const id = `${block.formId}-${field.name}`;
        return (
          <div key={field.name} className="space-y-1.5">
            {field.type === "checkbox" ? (
              <label
                htmlFor={id}
                className="flex cursor-pointer items-center gap-2 text-sm"
              >
                <input
                  id={id}
                  type="checkbox"
                  checked={values[field.name] === true}
                  disabled={submitting}
                  onChange={(event) =>
                    setValue(field.name, event.target.checked)
                  }
                  required={field.required}
                  className="h-4 w-4 rounded border"
                />
                {field.label}
              </label>
            ) : (
              <>
                <label htmlFor={id} className={labelClass}>
                  {field.label}
                  {field.required && (
                    <span className="ml-0.5 text-destructive">*</span>
                  )}
                </label>
                {field.type === "textarea" ? (
                  <textarea
                    id={id}
                    value={
                      typeof values[field.name] === "string"
                        ? (values[field.name] as string)
                        : ""
                    }
                    placeholder={field.placeholder}
                    required={field.required}
                    disabled={submitting}
                    rows={4}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm disabled:opacity-50"
                  />
                ) : field.type === "select" ? (
                  <select
                    id={id}
                    value={
                      typeof values[field.name] === "string"
                        ? (values[field.name] as string)
                        : ""
                    }
                    required={field.required}
                    disabled={submitting}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    className={fieldClass}
                  >
                    <option value="">Select…</option>
                    {(field.options ?? []).map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={id}
                    type={
                      field.type === "email"
                        ? "email"
                        : field.type === "number"
                          ? "number"
                          : "text"
                    }
                    value={
                      typeof values[field.name] === "string"
                        ? (values[field.name] as string)
                        : ""
                    }
                    placeholder={field.placeholder}
                    required={field.required}
                    disabled={submitting}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    className={fieldClass}
                  />
                )}
              </>
            )}
          </div>
        );
      })}

      {error && (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {submitting
          ? "Sending…"
          : (block.submitLabel ?? "Submit")}
      </button>
      <p className={hintClass}>
        This form is provided by a plugin. Only the fields above are sent.
      </p>
    </form>
  );
}
