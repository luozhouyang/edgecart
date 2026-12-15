import { MetadataField } from "@/components/admin/metadata-field";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { Button } from "@/components/ui/button";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { isFormDirty } from "@/lib/admin/form-dirty";
import { formatMoney } from "@/lib/storefront/money";
import type { AdminApi } from "@edgecart/admin-api";
import type {
  CustomerAddressDTO,
  CustomerAddressRequest,
  CustomerDTO,
  CustomerGroupDTO,
  CustomerGroupListResponse,
  CustomerListResponse,
  CustomerSegmentDTO,
  GiftCardDTO,
  Metadata,
  OrderDTO,
} from "@edgecart/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Loader2, Pencil, Plus, Trash2, Users } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import {
  buildCustomerSavePlan,
  parseMetadataJson,
} from "../-editor-payloads";
import {
  CUSTOMER_ADDRESS_FIELD_CONFIG,
  CUSTOMER_GROUP_PAGE_SIZE,
  CUSTOMER_PAGE_SIZE,
  buildCustomerAddressPayload,
  clampListOffset,
  customerAddressToDraft,
  emptyCustomerAddressDraft,
  findDefaultAddressId,
  formatCustomerAddressLabel,
  validateCustomerAddressDraft,
  type CustomerAddressDraft,
  type CustomerAddressErrors,
  type CustomerAddressField,
} from "./-customer-helpers";
import { CustomerGroupMembersDialog } from "./-customer-group-members-dialog";
import { ListPagination } from "./-list-pagination";

export const Route = createFileRoute("/admin/customers/")({
  head: () => ({ meta: [{ title: "Customers — EdgeCart" }] }),
  component: CustomersPage,
});

function CustomersPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminRequest();
  const [q, setQ] = useState("");
  const debouncedQ = useDebouncedValue(q);
  const [customerOffset, setCustomerOffset] = useState(0);
  const [groupOffset, setGroupOffset] = useState(0);
  const {
    data: customerData,
    error: customerError,
    mutate: mutateCustomers,
  } = useSWR<CustomerListResponse>(
    currentStoreId
      ? ["admin-customers", currentStoreId, debouncedQ, customerOffset]
      : null,
    () =>
      api!.customers.list({
        limit: CUSTOMER_PAGE_SIZE,
        offset: customerOffset,
        q: debouncedQ.trim() || undefined,
      }),
    { revalidateOnFocus: false }
  );
  const {
    data: groupData,
    error: groupError,
    mutate: mutateGroups,
  } = useSWR<CustomerGroupListResponse>(
    currentStoreId
      ? ["admin-customer-groups", currentStoreId, groupOffset]
      : null,
    () =>
      api!.customerGroups.list({
        limit: CUSTOMER_GROUP_PAGE_SIZE,
        offset: groupOffset,
      }),
    { revalidateOnFocus: false }
  );

  useEffect(() => {
    setCustomerOffset(0);
  }, [debouncedQ]);

  useEffect(() => {
    setCustomerOffset(0);
    setGroupOffset(0);
  }, [currentStoreId]);

  useEffect(() => {
    if (!customerData) return;
    const clamped = clampListOffset(
      customerOffset,
      CUSTOMER_PAGE_SIZE,
      customerData.count
    );
    if (clamped !== customerOffset) {
      setCustomerOffset(clamped);
    }
  }, [customerData, customerOffset]);

  useEffect(() => {
    if (!groupData) return;
    const clamped = clampListOffset(
      groupOffset,
      CUSTOMER_GROUP_PAGE_SIZE,
      groupData.count
    );
    if (clamped !== groupOffset) {
      setGroupOffset(clamped);
    }
  }, [groupData, groupOffset]);

  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [groupName, setGroupName] = useState("");
  const [editing, setEditing] = useState<CustomerDTO | null>(null);
  const [managingGroup, setManagingGroup] = useState<CustomerGroupDTO | null>(
    null
  );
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
      await api!.customers.create({
        email: email.trim(),
        ...(firstName.trim() ? { firstName: firstName.trim() } : {}),
        ...(lastName.trim() ? { lastName: lastName.trim() } : {}),
      });
      setEmail("");
      setFirstName("");
      setLastName("");
      setCustomerOffset(0);
      await mutateCustomers();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removeCustomer(id: string) {
    if (!window.confirm("Delete this customer?")) return;
    setError(null);
    try {
      await api!.customers.delete(id);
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
      await api!.customerGroups.create({ name: groupName.trim() });
      setGroupName("");
      setGroupOffset(0);
      await mutateGroups();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removeGroup(id: string) {
    if (!window.confirm("Delete this customer group?")) return;
    setError(null);
    try {
      await api!.customerGroups.delete(id);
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
          {customerData ? (
            <ListPagination
              count={customerData.count}
              offset={customerData.offset ?? customerOffset}
              limit={customerData.limit ?? CUSTOMER_PAGE_SIZE}
              onOffsetChange={setCustomerOffset}
              label="customers"
            />
          ) : null}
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
            {!groupData ? (
              <div className="h-20 animate-pulse rounded-md bg-muted" />
            ) : groupData.customerGroups.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No groups yet.
              </p>
            ) : (
              groupData.customerGroups.map((group) => (
                <div
                  key={group.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium">{group.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {group.customersCount} member
                      {group.customersCount === 1 ? "" : "s"}
                    </p>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setManagingGroup(group)}
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                      aria-label={`Manage members of ${group.name}`}
                    >
                      <Users className="h-3.5 w-3.5" /> Members
                    </button>
                    <button
                      type="button"
                      onClick={() => removeGroup(group.id)}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`Delete ${group.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
          {groupData ? (
            <ListPagination
              count={groupData.count}
              offset={groupData.offset ?? groupOffset}
              limit={groupData.limit ?? CUSTOMER_GROUP_PAGE_SIZE}
              onOffsetChange={setGroupOffset}
              label="groups"
            />
          ) : null}
        </section>
      </div>

      {editing && api ? (
        <CustomerEditDialog
          customer={editing}
          api={api}
          onClose={() => setEditing(null)}
          onSaved={mutateCustomers}
        />
      ) : null}
      {managingGroup && api ? (
        <CustomerGroupMembersDialog
          key={managingGroup.id}
          group={managingGroup}
          storeId={currentStoreId}
          api={api}
          onClose={() => setManagingGroup(null)}
          onChanged={mutateGroups}
        />
      ) : null}
    </div>
  );
}

function CustomerInsights({ customerId }: { customerId: string }) {
  const { api, storeId } = useAdminRequest();
  const orders = useSWR<{ orders: OrderDTO[]; count: number }>(
    api && storeId
      ? ["admin-customer-orders", storeId, customerId]
      : null,
    () => api!.orders.list({ customerId, limit: 5 }),
    { revalidateOnFocus: false }
  );
  const segments = useSWR<CustomerSegmentDTO[]>(
    api && storeId
      ? ["admin-customer-segments", storeId, customerId]
      : null,
    () => api!.customers.segments(customerId),
    { revalidateOnFocus: false }
  );
  const giftCards = useSWR<{ giftCards: GiftCardDTO[]; count: number }>(
    api && storeId
      ? ["admin-customer-gift-cards", storeId, customerId]
      : null,
    () => api!.giftCards.list({ customerId, limit: 5 }),
    { revalidateOnFocus: false }
  );

  const orderRows = orders.data?.orders ?? [];
  const segmentRows = segments.data ?? [];
  const cardRows = giftCards.data?.giftCards ?? [];

  return (
    <div className="space-y-3">
      <section className="space-y-2 rounded-md border p-3">
        <h3 className="text-sm font-medium">Segments</h3>
        {segments.error ? (
          <p role="alert" className="text-xs text-destructive">
            {adminErrorMessage(segments.error)}
          </p>
        ) : segments.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : segmentRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            This customer does not match any dynamic segment.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {segmentRows.map((segment) => (
              <span
                key={segment.id}
                className="rounded-full border px-2 py-0.5 text-xs"
              >
                {segment.name}
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-md border p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Recent orders</h3>
          {orders.data ? (
            <span className="text-xs text-muted-foreground">
              {orders.data.count} total
            </span>
          ) : null}
        </div>
        {orders.error ? (
          <p role="alert" className="text-xs text-destructive">
            {adminErrorMessage(orders.error)}
          </p>
        ) : orders.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : orderRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">No orders yet.</p>
        ) : (
          <ul className="divide-y rounded-md border text-xs">
            {orderRows.map((order) => (
              <li key={order.id}>
                <Link
                  to="/admin/orders/$id"
                  params={{ id: order.id }}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-muted/40"
                >
                  <span>
                    <span className="block font-medium">
                      #{order.displayId}
                    </span>
                    <span className="text-muted-foreground">
                      {order.status} · {order.paymentStatus}
                    </span>
                  </span>
                  <span className="font-medium">
                    {formatMoney(order.total, order.currencyCode)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2 rounded-md border p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Gift cards</h3>
          <Link
            to="/admin/gift-cards"
            className="text-xs underline underline-offset-4"
          >
            Manage
          </Link>
        </div>
        {giftCards.error ? (
          <p role="alert" className="text-xs text-destructive">
            {adminErrorMessage(giftCards.error)}
          </p>
        ) : giftCards.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : cardRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">No gift cards.</p>
        ) : (
          <ul className="divide-y rounded-md border text-xs">
            {cardRows.map((card) => (
              <li
                key={card.id}
                className="flex items-center justify-between gap-2 px-2.5 py-2"
              >
                <span className="font-medium">
                  •••• {card.codeLast4}
                </span>
                <span className="text-muted-foreground">
                  {card.status} · {formatMoney(card.balance, card.currencyCode)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

type AddressEditorState =
  | { mode: "create" }
  | { mode: "edit"; addressId: string };

interface AddressMutationContext {
  addressId?: string;
  isDefaultShipping?: boolean;
  isDefaultBilling?: boolean;
}

function CustomerEditDialog({
  customer,
  api,
  onClose,
  onSaved,
}: {
  customer: CustomerDTO;
  api: AdminApi;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const formId = `${titleId}-customer-form`;
  const [currentCustomer, setCurrentCustomer] = useState(customer);
  const [form, setForm] = useState({
    email: customer.email ?? "",
    firstName: customer.firstName ?? "",
    lastName: customer.lastName ?? "",
    companyName: customer.companyName ?? "",
    phone: customer.phone ?? "",
    metadata: JSON.stringify(customer.metadata ?? {}, null, 2),
  });
  const [defaultShippingId, setDefaultShippingId] = useState(() =>
    findDefaultAddressId(customer.addresses, "shipping")
  );
  const [defaultBillingId, setDefaultBillingId] = useState(() =>
    findDefaultAddressId(customer.addresses, "billing")
  );
  const [saving, setSaving] = useState(false);
  const [metafieldDirty, setMetafieldDirty] = useState(false);
  const [metafieldSaving, setMetafieldSaving] = useState(false);
  const [addressEditor, setAddressEditor] =
    useState<AddressEditorState | null>(null);
  const [addressDraft, setAddressDraft] = useState<CustomerAddressDraft>(
    emptyCustomerAddressDraft
  );
  const [addressInitialDraft, setAddressInitialDraft] =
    useState<CustomerAddressDraft>(emptyCustomerAddressDraft);
  const [addressErrors, setAddressErrors] = useState<CustomerAddressErrors>(
    {}
  );
  const [addressSaving, setAddressSaving] = useState(false);
  const [deletingAddressId, setDeletingAddressId] = useState<string | null>(
    null
  );
  const [addressError, setAddressError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const addressDirty =
    addressEditor !== null && isFormDirty(addressInitialDraft, addressDraft);
  const addressBusy = addressSaving || deletingAddressId !== null;
  const addressLocked = addressEditor !== null || addressBusy;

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

  function applyRefreshedCustomer(
    fresh: CustomerDTO,
    context: AddressMutationContext = {}
  ) {
    setCurrentCustomer(fresh);
    const freshShipping = findDefaultAddressId(fresh.addresses, "shipping");
    const freshBilling = findDefaultAddressId(fresh.addresses, "billing");

    setDefaultShippingId((current) => {
      if (context.isDefaultShipping) return freshShipping;
      if (context.addressId && current === context.addressId) {
        return freshShipping;
      }
      if (
        current &&
        !fresh.addresses.some((address) => address.id === current)
      ) {
        return freshShipping;
      }
      return current;
    });
    setDefaultBillingId((current) => {
      if (context.isDefaultBilling) return freshBilling;
      if (context.addressId && current === context.addressId) {
        return freshBilling;
      }
      if (
        current &&
        !fresh.addresses.some((address) => address.id === current)
      ) {
        return freshBilling;
      }
      return current;
    });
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
    if (addressSaving) {
      setError(
        "Address changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    if (deletingAddressId) {
      setError(
        "The address deletion is still in progress. Wait for it to finish before closing."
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
    if (
      addressDirty &&
      !window.confirm(
        "Discard unsaved address changes and close the customer editor?"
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
    if (addressSaving) {
      setError(
        "Address changes are still saving. Wait for them to finish before saving the customer."
      );
      return;
    }
    if (deletingAddressId) {
      setError(
        "An address deletion is still in progress. Wait for it to finish before saving the customer."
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
    if (
      addressDirty &&
      !window.confirm(
        "Unsaved address changes will be discarded if you save the customer now. Continue?"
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
      currentCustomer,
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
        await api.customers.update(currentCustomer.id, {
          ...plan.customer,
          updatedAt: currentCustomer.updatedAt,
        });
      }

      for (const update of plan.addresses) {
        await api.customers.addresses.update(
          currentCustomer.id,
          update.addressId,
          update.body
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

  function beginAddressEdit(address?: CustomerAddressDTO) {
    if (addressLocked) {
      return;
    }
    if (
      addressDirty &&
      !window.confirm("Discard unsaved address changes?")
    ) {
      return;
    }
    const draft = customerAddressToDraft(address ?? null);
    setAddressDraft(draft);
    setAddressInitialDraft(draft);
    setAddressErrors({});
    setAddressError(null);
    setAddressEditor(
      address ? { mode: "edit", addressId: address.id } : { mode: "create" }
    );
  }

  function cancelAddressEdit() {
    if (addressSaving) {
      return;
    }
    if (
      addressDirty &&
      !window.confirm("Discard unsaved address changes?")
    ) {
      return;
    }
    setAddressEditor(null);
    setAddressErrors({});
    setAddressError(null);
  }

  function updateAddressField<K extends keyof CustomerAddressDraft>(
    key: K,
    value: CustomerAddressDraft[K]
  ) {
    setAddressDraft((current) => ({ ...current, [key]: value }));
    const field = key as CustomerAddressField;
    setAddressErrors((current) => {
      if (!(field in current)) {
        return current;
      }
      const next = { ...current };
      delete next[field];
      return next;
    });
  }

  async function handleAddressSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!addressEditor || addressSaving) {
      return;
    }
    const errors = validateCustomerAddressDraft(addressDraft);
    setAddressErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }
    const payload: CustomerAddressRequest =
      buildCustomerAddressPayload(addressDraft);
    const addressId =
      addressEditor.mode === "edit" ? addressEditor.addressId : undefined;

    setAddressError(null);
    setAddressSaving(true);
    try {
      if (addressId) {
        await api.customers.addresses.update(
          currentCustomer.id,
          addressId,
          payload
        );
      } else {
        await api.customers.addresses.create(currentCustomer.id, payload);
      }
      const fresh = await api.customers.get(currentCustomer.id);
      applyRefreshedCustomer(fresh, {
        addressId,
        isDefaultShipping: payload.isDefaultShipping,
        isDefaultBilling: payload.isDefaultBilling,
      });
      setAddressEditor(null);
      setAddressErrors({});
      try {
        await onSaved();
      } catch {
        // The customer was refreshed; the list can revalidate later.
      }
    } catch (cause) {
      setAddressError(adminErrorMessage(cause));
    } finally {
      setAddressSaving(false);
    }
  }

  async function removeAddress(address: CustomerAddressDTO, index: number) {
    if (addressLocked) {
      return;
    }
    const label = formatCustomerAddressLabel(address, index);
    if (!window.confirm(`Delete ${label}?`)) {
      return;
    }
    setAddressError(null);
    setDeletingAddressId(address.id);
    try {
      await api.customers.addresses.delete(currentCustomer.id, address.id);
      const fresh = await api.customers.get(currentCustomer.id);
      applyRefreshedCustomer(fresh, { addressId: address.id });
      try {
        await onSaved();
      } catch {
        // The customer was refreshed; the list can revalidate later.
      }
    } catch (cause) {
      setAddressError(adminErrorMessage(cause));
    } finally {
      setDeletingAddressId(null);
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
      <div className="flex h-full flex-col">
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
          <form id={formId} onSubmit={handleSubmit} className="space-y-4">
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
          </form>

          <MetafieldsEditor
            ownerType="customer"
            ownerId={customer.id}
            onDirtyChange={setMetafieldDirty}
            onSavingChange={setMetafieldSaving}
          />

          <section
            aria-labelledby={`${titleId}-addresses`}
            className="space-y-3 rounded-md border p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id={`${titleId}-addresses`} className="text-sm font-medium">
                Addresses
              </h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => beginAddressEdit()}
                disabled={addressLocked}
              >
                <Plus className="h-3.5 w-3.5" /> Add address
              </Button>
            </div>

            {addressError ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-xs text-destructive"
              >
                {addressError}
              </p>
            ) : null}

            {currentCustomer.addresses.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No saved addresses yet. Add an address to use it as the
                customer&apos;s default shipping or billing address.
              </p>
            ) : (
              <ul className="divide-y rounded-md border">
                {currentCustomer.addresses.map((address, index) => {
                  const label = formatCustomerAddressLabel(address, index);
                  const deleting = deletingAddressId === address.id;
                  return (
                    <li
                      key={address.id}
                      className="flex items-start justify-between gap-2 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{label}</p>
                        {(address.isDefaultShipping ||
                          address.isDefaultBilling) && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {address.isDefaultShipping ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                Default shipping
                              </span>
                            ) : null}
                            {address.isDefaultBilling ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                Default billing
                              </span>
                            ) : null}
                          </div>
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => beginAddressEdit(address)}
                          disabled={addressLocked}
                          className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                          aria-label={`Edit ${label}`}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeAddress(address, index)}
                          disabled={addressLocked}
                          className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                          aria-label={`Delete ${label}`}
                        >
                          {deleting ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Trash2 className="h-4 w-4" />
                          )}
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

            {addressEditor ? (
              <form
                onSubmit={handleAddressSubmit}
                className="space-y-3 rounded-md border bg-muted/20 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-medium">
                    {addressEditor.mode === "create"
                      ? "New address"
                      : "Edit address"}
                  </h4>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {CUSTOMER_ADDRESS_FIELD_CONFIG.map((field) => (
                    <label
                      key={field.field}
                      className={
                        field.field === "address1" ||
                        field.field === "address2"
                          ? "flex flex-col gap-1 text-sm sm:col-span-2"
                          : "flex flex-col gap-1 text-sm"
                      }
                    >
                      <span className="text-muted-foreground">
                        {field.label}
                        {field.required ? " *" : ""}
                      </span>
                      <input
                        value={addressDraft[field.field]}
                        onChange={(event) =>
                          updateAddressField(
                            field.field,
                            event.target.value
                          )
                        }
                        maxLength={field.maxLength}
                        disabled={addressSaving}
                        aria-invalid={
                          addressErrors[field.field] ? true : undefined
                        }
                        aria-describedby={
                          addressErrors[field.field]
                            ? `${formId}-${field.field}-error`
                            : undefined
                        }
                        className="h-8 rounded-md border bg-transparent px-2 disabled:opacity-40"
                      />
                      {addressErrors[field.field] ? (
                        <span
                          id={`${formId}-${field.field}-error`}
                          role="alert"
                          className="text-xs text-destructive"
                        >
                          {addressErrors[field.field]}
                        </span>
                      ) : null}
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap gap-4 text-sm">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={addressDraft.isDefaultShipping}
                      onChange={(event) =>
                        updateAddressField(
                          "isDefaultShipping",
                          event.target.checked
                        )
                      }
                      disabled={addressSaving}
                    />
                    Default shipping
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={addressDraft.isDefaultBilling}
                      onChange={(event) =>
                        updateAddressField(
                          "isDefaultBilling",
                          event.target.checked
                        )
                      }
                      disabled={addressSaving}
                    />
                    Default billing
                  </label>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={cancelAddressEdit}
                    disabled={addressSaving}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      addressSaving ||
                      (addressEditor.mode === "edit" && !addressDirty)
                    }
                  >
                    {addressSaving
                      ? "Saving…"
                      : addressEditor.mode === "create"
                        ? "Add address"
                        : "Save address"}
                  </Button>
                </div>
              </form>
            ) : null}
          </section>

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
              {currentCustomer.addresses.length === 0
                ? "No saved addresses yet. Add an address above to select a default."
                : "Switching a default clears the previously selected address. New orders use these defaults."}
            </p>
            {currentCustomer.addresses.length > 0 ? (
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
                    {currentCustomer.addresses.map((address, index) => (
                      <option key={address.id} value={address.id}>
                        {formatCustomerAddressLabel(address, index)}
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
                    {currentCustomer.addresses.map((address, index) => (
                      <option key={address.id} value={address.id}>
                        {formatCustomerAddressLabel(address, index)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
          </fieldset>

          <CustomerInsights customerId={customer.id} />

          <p className="text-sm">
            <span className="text-muted-foreground">
              Storefront account:{" "}
            </span>
            {currentCustomer.hasAccount ? "Yes" : "No"}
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
            disabled={
              saving ||
              metafieldSaving ||
              addressSaving ||
              deletingAddressId !== null
            }
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={
              saving ||
              metafieldSaving ||
              addressSaving ||
              deletingAddressId !== null
            }
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
