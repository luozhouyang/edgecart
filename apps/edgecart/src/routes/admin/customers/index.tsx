import { CustomerCreateDialog } from "@/components/admin/customers/customer-create-dialog";
import { CustomerEditDialog } from "@/components/admin/customers/customer-edit-dialog";
import { ListPagination } from "@/components/admin/list-pagination";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  CUSTOMER_PAGE_SIZE,
  clampListOffset,
} from "@/lib/admin/customer-helpers";
import type { CustomerDTO, CustomerListResponse } from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, Users } from "lucide-react";
import { useEffect, useId, useState } from "react";

export const Route = createFileRoute("/admin/customers/")({
  head: () => ({ meta: [{ title: "Customers — EdgeCart" }] }),
  component: CustomersPage,
});

function CustomersPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
  const searchId = useId();
  const [q, setQ] = useState("");
  const debouncedQ = useDebouncedValue(q);
  const [customerOffset, setCustomerOffset] = useState(0);
  const {
    data: customerData,
    error: customerError,
    refetch: mutateCustomers,
  } = useQuery<CustomerListResponse>({
    queryKey: [
      "admin-customers",
      currentStoreId ?? "none",
      debouncedQ,
      customerOffset,
    ],
    queryFn: () =>
      api!.customers.list({
        limit: CUSTOMER_PAGE_SIZE,
        offset: customerOffset,
        q: debouncedQ.trim() || undefined,
      }),
    enabled: Boolean(currentStoreId && api),
  });
  useEffect(() => {
    setCustomerOffset(0);
  }, [debouncedQ]);

  useEffect(() => {
    setCustomerOffset(0);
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

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<CustomerDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its customers.
      </div>
    );
  }

  async function removeCustomer(id: string) {
    const confirmed = await confirm({
      title: "Delete this customer?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    setError(null);
    try {
      await api!.customers.delete(id);
      await mutateCustomers();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Customers</h1>
          <p className="text-sm text-muted-foreground">
            Buyer records and customer insights.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => setCreating(true)}
        >
          <Plus className="h-4 w-4" /> New customer
        </Button>
      </div>

      {(error || customerError) && (
        <Alert variant="destructive">
          <AlertDescription>
            {error ?? adminErrorMessage(customerError)}
          </AlertDescription>
        </Alert>
      )}

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Users className="h-4 w-4" />
              <h2 className="text-base font-semibold">Customers</h2>
            </CardTitle>
            <Input
              id={searchId}
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Search email or name"
              aria-label="Search email or name"
              className="w-56"
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-4 p-5">

        {!customerData ? (
          <div className="h-32 animate-pulse rounded-md bg-muted" />
        ) : customerData.customers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No customers yet.</p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <Table>
              <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-3 py-2">Customer</TableHead>
                  <TableHead className="px-3 py-2">Email</TableHead>
                  <TableHead className="px-3 py-2">Account</TableHead>
                  <TableHead className="px-3 py-2" />
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y">
                {customerData.customers.map((customer) => (
                  <TableRow key={customer.id}>
                    <TableCell className="px-3 py-2 font-medium">
                      {[customer.firstName, customer.lastName]
                        .filter(Boolean)
                        .join(" ") || "—"}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-muted-foreground">
                      {customer.email ?? "—"}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-muted-foreground">
                      {customer.hasAccount ? "Yes" : "No"}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setEditing(customer)}
                          className="text-muted-foreground hover:text-foreground"
                          aria-label="Edit customer"
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => void removeCustomer(customer.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label="Delete customer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {customerData ? (
          <ListPagination
            count={customerData.count}
            offset={customerData.offset ?? customerOffset}
            limit={customerData.limit ?? CUSTOMER_PAGE_SIZE}
            onOffsetChange={setCustomerOffset}
          />
        ) : null}
        </CardContent>
      </Card>

      {creating && api ? (
        <CustomerCreateDialog
          onClose={() => setCreating(false)}
          onCreate={async (input) => {
            await api.customers.create(input);
            setCustomerOffset(0);
            await mutateCustomers();
          }}
        />
      ) : null}

      {editing && api ? (
        <CustomerEditDialog
          customer={editing}
          api={api}
          onClose={() => setEditing(null)}
          onSaved={mutateCustomers}
        />
      ) : null}
    </div>
  );
}
