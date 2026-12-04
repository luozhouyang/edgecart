import { useAdminRequest } from "@/hooks/use-admin-request";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { CustomerDTO, CustomerGroupDTO } from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Plus, Trash2, Users } from "lucide-react";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/customers/")({
  head: () => ({ meta: [{ title: "Customers — EdgeCart" }] }),
  component: CustomersPage,
});

interface CustomerListResponse {
  customers: CustomerDTO[];
  count: number;
}

interface GroupListResponse {
  customer_groups: CustomerGroupDTO[];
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
          ...(firstName.trim() ? { first_name: firstName.trim() } : {}),
          ...(lastName.trim() ? { last_name: lastName.trim() } : {}),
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
                        {[customer.first_name, customer.last_name]
                          .filter(Boolean)
                          .join(" ") || "—"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {customer.email ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {customer.has_account ? "Yes" : "No"}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => removeCustomer(customer.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label="Delete customer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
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
            {(groupData?.customer_groups ?? []).length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No groups yet.
              </p>
            ) : (
              groupData?.customer_groups.map((group) => (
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
    </div>
  );
}
