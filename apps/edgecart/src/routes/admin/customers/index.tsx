import { MetadataField } from "@/components/admin/metadata-field";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { Button } from "@/components/ui/button";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { AdminRequest } from "@edgecart/admin-api";
import type {
  CustomerAddressDTO,
  CustomerDTO,
  CustomerGroupDTO,
  Metadata,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Pencil, Plus, Trash2, Users } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import {
  buildCustomerSavePlan,
  parseMetadataJson,
} from "../-editor-payloads";

export const Route = createFileRoute("/admin/customers/")({
  head: () => ({ meta: [{ title: "Customers — EdgeCart" }] }),
  component: CustomersPage,
});

interface CustomerListResponse {
  customers: CustomerDTO[];
  count: number;
}

interface GroupListResponse {
  customerGroups: CustomerGroupDTO[];
}

function addressLabel(address: CustomerAddressDTO, index: number): string {
  const name = address.addressName ?? `Address ${index + 1}`;
  const location = [
    address.address1,
    address.city,
    address.province,
    address.postalCode,
    address.countryCode?.toUpperCase(),
  ]
    .filter(Boolean)
    .join(", ");

  return location ? `${name} — ${location}` : name;
}

function CustomersPage() {
  const { currentStoreId } = useCurrentStore();
  const { request } = useAdminRequest();
  const [q, setQ] = useState("");
  const debouncedQ = useDebouncedValue(q);
  const {
    data: customerData,
    error: customerError,
    mutate: mutateCustomers,
  } = useSWR<CustomerListResponse>(
    currentStoreId ? ["admin-customers", currentStoreId, debouncedQ] : null,
    () =>
      request!<CustomerListResponse>(
        `/customers?limit=100${
          debouncedQ.trim() ? `&q=${encodeURIComponent(debouncedQ.trim())}` : ""
        }`
      ),
    { revalidateOnFocus: false }
  );
  const {
    data: groupData,
    error: groupError,
    mutate: mutateGroups,
  } = useSWR<GroupListResponse>(
    currentStoreId ? ["admin-customer-groups", currentStoreId] : null,
    () => request!<GroupListResponse>("/customer-groups?limit=100"),
    { revalidateOnFocus: false }
  );

  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [groupName, setGroupName] = useState("");
  const [editing, setEditing] = useState<CustomerDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its customers.
      </div>
    );
  }

  async function addCustomer(event: FormEvent) {
    event.preventDefault();
    if (!email.trim()) return;
    setError(null);
    try {
      await request!("/customers", {
        body: {
          email: email.trim(),
          ...(firstName.trim() ? { firstName: firstName.trim() } : {}),
          ...(lastName.trim() ? { lastName: lastName.trim() } : {}),
        },
      });
      setEmail("");
      setFirstName("");
      setLastName("");
      await mutateCustomers();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removeCustomer(id: string) {
    if (!window.confirm("Delete this customer?")) return;
    setError(null);
    try {
      await request!(`/customers/${id}`, { method: "DELETE" });
      await mutateCustomers();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function addGroup(event: FormEvent) {
    event.preventDefault();
    if (!groupName.trim()) return;
    setError(null);
    try {
      await request!("/customer-groups", {
        body: { name: groupName.trim() },
      });
      setGroupName("");
      await mutateGroups();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removeGroup(id: string) {
    if (!window.confirm("Delete this customer group?")) return;
    setError(null);
    try {
      await request!(`/customer-groups/${id}`, { method: "DELETE" });
      await mutateGroups();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div>
        <h1 className="text-2xl font-bold">Customers</h1>
        <p className="text-sm text-muted-foreground">
          Buyer records and customer groups for pricing rules.
        </p>
      </div>

      {(error || customerError || groupError) && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ?? adminErrorMessage(customerError ?? groupError)}
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <section className="space-y-4 rounded-lg border bg-card p-5 xl:col-span-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4" />
              <h2 className="text-base font-semibold">Customers</h2>
            </div>
            <input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Search email or name"
              className="h-8 w-56 rounded-md border bg-transparent px-2 text-sm"
            />
          </div>

          <form
            onSubmit={addCustomer}
            className="flex flex-wrap items-end gap-2 border-b pb-4"
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Email</span>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                className="h-8 w-52 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">First name</span>
              <input
                value={firstName}
                onChange={(event) => setFirstName(event.target.value)}
                className="h-8 w-32 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Last name</span>
              <input
                value={lastName}
                onChange={(event) => setLastName(event.target.value)}
                className="h-8 w-32 rounded-md border bg-transparent px-2"
              />
            </label>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add
            </button>
          </form>

          {!customerData ? (
            <div className="h-32 animate-pulse rounded-md bg-muted" />
          ) : customerData.customers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No customers yet.</p>
          ) : (
            <div className="overflow-hidden rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Account</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {customerData.customers.map((customer) => (
                    <tr key={customer.id}>
                      <td className="px-3 py-2 font-medium">
                        {[customer.firstName, customer.lastName]
                          .filter(Boolean)
                          .join(" ") || "—"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {customer.email ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {customer.hasAccount ? "Yes" : "No"}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setEditing(customer)}
                            className="text-muted-foreground hover:text-foreground"
                            aria-label="Edit customer"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeCustomer(customer.id)}
                            className="text-muted-foreground hover:text-destructive"
                            aria-label="Delete customer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="space-y-4 rounded-lg border bg-card p-5">
          <h2 className="text-base font-semibold">Customer groups</h2>
          <form onSubmit={addGroup} className="flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Name</span>
              <input
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
                required
                className="h-8 rounded-md border bg-transparent px-2"
              />
            </label>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add
            </button>
          </form>
          <div className="divide-y rounded-md border">
            {(groupData?.customerGroups ?? []).length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No groups yet.
              </p>
            ) : (
              groupData?.customerGroups.map((group) => (
                <div
                  key={group.id}
                  className="flex items-center justify-between px-3 py-2 text-sm"
                >
                  <span className="font-medium">{group.name}</span>
                  <button
                    type="button"
                    onClick={() => removeGroup(group.id)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${group.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {editing && request ? (
        <CustomerEditDialog
          customer={editing}
          request={request}
          onClose={() => setEditing(null)}
          onSaved={mutateCustomers}
        />
      ) : null}
    </div>
  );
}

function CustomerEditDialog({
  customer,
  request,
  onClose,
  onSaved,
}: {
  customer: CustomerDTO;
  request: AdminRequest;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [form, setForm] = useState({
    email: customer.email ?? "",
    firstName: customer.firstName ?? "",
    lastName: customer.lastName ?? "",
    companyName: customer.companyName ?? "",
    phone: customer.phone ?? "",
    metadata: JSON.stringify(customer.metadata ?? {}, null, 2),
  });
  const [defaultShippingId, setDefaultShippingId] = useState(
    customer.addresses.find((address) => address.isDefaultShipping)?.id ?? ""
  );
  const [defaultBillingId, setDefaultBillingId] = useState(
    customer.addresses.find((address) => address.isDefaultBilling)?.id ?? ""
  );
  const [saving, setSaving] = useState(false);
  const [metafieldDirty, setMetafieldDirty] = useState(false);
  const [metafieldSaving, setMetafieldSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function requestClose() {
    if (saving) {
      return;
    }
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    if (
      metafieldDirty &&
      !window.confirm(
        "Discard unsaved metafield changes and close the customer editor?"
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
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before saving the customer."
      );
      return;
    }
    if (
      metafieldDirty &&
      !window.confirm(
        "Unsaved metafield changes will be discarded if you save the customer now. Continue?"
      )
    ) {
      return;
    }

    let metadata: Metadata;
    try {
      metadata = parseMetadataJson(form.metadata);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid metadata.");
      return;
    }

    const plan = buildCustomerSavePlan(
      customer,
      {
        email: form.email,
        firstName: form.firstName,
        lastName: form.lastName,
        companyName: form.companyName,
        phone: form.phone,
        metadata,
      },
      { shippingId: defaultShippingId, billingId: defaultBillingId }
    );

    setError(null);
    setSaving(true);

    try {
      if (Object.keys(plan.customer).length > 0) {
        await request(`/customers/${customer.id}`, { body: plan.customer });
      }

      for (const update of plan.addresses) {
        await request(
          `/customers/${customer.id}/addresses/${update.addressId}`,
          { body: update.body }
        );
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
      className="m-0 ml-auto h-dvh w-[min(28rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            Edit customer
          </h2>
          <p className="text-sm text-muted-foreground">
            Update the buyer record. Only changed fields are saved; empty
            fields are cleared.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Email</span>
            <input
              type="email"
              value={form.email}
              onChange={(event) => updateField("email", event.target.value)}
              className="h-8 rounded-md border bg-transparent px-2"
              maxLength={320}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">First name</span>
            <input
              value={form.firstName}
              onChange={(event) =>
                updateField("firstName", event.target.value)
              }
              className="h-8 rounded-md border bg-transparent px-2"
              maxLength={100}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Last name</span>
            <input
              value={form.lastName}
              onChange={(event) => updateField("lastName", event.target.value)}
              className="h-8 rounded-md border bg-transparent px-2"
              maxLength={100}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Company</span>
            <input
              value={form.companyName}
              onChange={(event) =>
                updateField("companyName", event.target.value)
              }
              className="h-8 rounded-md border bg-transparent px-2"
              maxLength={200}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Phone</span>
            <input
              value={form.phone}
              onChange={(event) => updateField("phone", event.target.value)}
              className="h-8 rounded-md border bg-transparent px-2"
              maxLength={32}
            />
          </label>
          <MetadataField
            value={form.metadata}
            onChange={(value) => updateField("metadata", value)}
            disabled={saving}
          />

          <MetafieldsEditor
            ownerType="customer"
            ownerId={customer.id}
            onDirtyChange={setMetafieldDirty}
            onSavingChange={setMetafieldSaving}
          />

          <fieldset
            className="space-y-3 rounded-md border p-3"
            aria-describedby={`${titleId}-address-help`}
          >
            <legend className="px-1 text-sm font-medium">
              Default addresses
            </legend>
            <p
              id={`${titleId}-address-help`}
              className="text-xs text-muted-foreground"
            >
              {customer.addresses.length === 0
                ? "No saved addresses. Create addresses through the customer API or the storefront account."
                : "Switching a default clears the previously selected address. New orders use these defaults."}
            </p>
            {customer.addresses.length > 0 ? (
              <div className="space-y-3">
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-muted-foreground">
                    Default shipping address
                  </span>
                  <select
                    value={defaultShippingId}
                    onChange={(event) =>
                      setDefaultShippingId(event.target.value)
                    }
                    className="h-8 rounded-md border bg-transparent px-2"
                  >
                    <option value="">No default</option>
                    {customer.addresses.map((address, index) => (
                      <option key={address.id} value={address.id}>
                        {addressLabel(address, index)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-muted-foreground">
                    Default billing address
                  </span>
                  <select
                    value={defaultBillingId}
                    onChange={(event) =>
                      setDefaultBillingId(event.target.value)
                    }
                    className="h-8 rounded-md border bg-transparent px-2"
                  >
                    <option value="">No default</option>
                    {customer.addresses.map((address, index) => (
                      <option key={address.id} value={address.id}>
                        {addressLabel(address, index)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
          </fieldset>

          <p className="text-sm">
            <span className="text-muted-foreground">
              Storefront account:{" "}
            </span>
            {customer.hasAccount ? "Yes" : "No"}
            <span className="ml-1 text-xs text-muted-foreground">
              (set by authentication, read-only here)
            </span>
          </p>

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
            disabled={saving || metafieldSaving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving || metafieldSaving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
