import type { CartAddressDTO, CartAddressRequest } from "@edgecart/contract";
import { Loader2 } from "lucide-react";
import type { FormEvent } from "react";

const FIELDS = [
  { name: "firstName", label: "First name", autoComplete: "given-name" },
  { name: "lastName", label: "Last name", autoComplete: "family-name" },
  { name: "company", label: "Company", autoComplete: "organization" },
  { name: "address1", label: "Address", autoComplete: "address-line1" },
  { name: "address2", label: "Apartment, suite", autoComplete: "address-line2" },
  { name: "city", label: "City", autoComplete: "address-level2" },
  { name: "province", label: "Province / state", autoComplete: "address-level1" },
  { name: "postalCode", label: "Postal code", autoComplete: "postal-code" },
  { name: "countryCode", label: "Country code", autoComplete: "country" },
  { name: "phone", label: "Phone", autoComplete: "tel" },
] as const;

function readField(form: FormData, name: string): string | null {
  const value = String(form.get(name) ?? "").trim();
  if (value === "") {
    return null;
  }
  return name === "countryCode" ? value.toUpperCase() : value;
}

/**
 * Server-validated address form. Fields are uncontrolled so a cart
 * repricing (another line mutation, for example) does not wipe typing.
 */
export function AddressForm({
  title,
  initial,
  submitLabel = "Save address",
  busy,
  onSubmit,
}: {
  title: string;
  initial: CartAddressDTO | null;
  submitLabel?: string;
  busy: boolean;
  onSubmit: (address: CartAddressRequest) => Promise<unknown>;
}) {
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) {
      return;
    }
    const form = new FormData(event.currentTarget);
    const address: CartAddressRequest = {};
    for (const field of FIELDS) {
      address[field.name] = readField(form, field.name);
    }
    await onSubmit(address);
  }

  return (
    <form
      key={initial?.id ?? "new"}
      onSubmit={handleSubmit}
      className="rounded-lg border p-4"
    >
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {FIELDS.map((field) => (
          <label
            key={field.name}
            className="flex flex-col gap-1 text-sm"
          >
            <span className="text-muted-foreground">{field.label}</span>
            <input
              name={field.name}
              defaultValue={initial?.[field.name] ?? ""}
              autoComplete={field.autoComplete}
              maxLength={field.name === "countryCode" ? 2 : 255}
              disabled={busy}
              className="h-8 rounded-md border bg-transparent px-2 disabled:opacity-40"
            />
          </label>
        ))}
      </div>
      <button
        type="submit"
        disabled={busy}
        className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm disabled:opacity-40"
      >
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {submitLabel}
      </button>
    </form>
  );
}
