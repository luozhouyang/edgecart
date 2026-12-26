import { AddressPanel } from "@/components/storefront/account-address-panel";
import { SignInPanel } from "@/components/storefront/account-sign-in-panel";
import { useStorefront } from "@/components/storefront/storefront-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { signOut, useSession } from "@/lib/auth-client";
import { formatMoney } from "@/lib/storefront/money";
import type { CustomerDTO, OrderListResponse } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { LogOut } from "lucide-react";

interface AccountData {
  customer: CustomerDTO;
  orders: OrderListResponse;
}

function AccountPage() {
  const { api, config, locale } = useStorefront();
  const { data: session, isPending } = useSession();
  const signedIn = Boolean(session?.user);
  const { data, error, refetch: mutate, isLoading } = useQuery<AccountData>({
    queryKey: ["store-account", config.store.id, session?.user.id ?? "none"],
    queryFn: async () => {
      // Ensure the buyer record exists before reading orders/addresses.
      await api.customers.ensure();
      const customer = await api.customers.get();
      if (!customer) {
        throw new Error("Customer account not found");
      }
      const orders = await api.orders.list({ limit: 20 });
      return { customer, orders };
    },
    enabled: signedIn,
  });

  if (isPending) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        Loading…
      </div>
    );
  }

  if (!signedIn) {
    return <SignInPanel />;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
          <p className="text-sm text-muted-foreground">{session?.user.email}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            await signOut();
            window.location.reload();
          }}
          className="gap-2"
        >
          <LogOut className="h-4 w-4" /> Sign out
        </Button>
      </div>

      {error && (
        <Alert
          variant="destructive"
          className="rounded-xl border-destructive/30 bg-destructive/5 p-4 text-sm"
        >
          {error instanceof Error ? error.message : "Could not load account."}
        </Alert>
      )}

      {isLoading && !data ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="space-y-1">
              <CardTitle>
                <h2 className="text-base font-semibold">Orders</h2>
              </CardTitle>
              <CardDescription className="text-xs">
                Open an order to view purchased gift cards and their codes.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!data || data.orders.orders.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No orders yet.{" "}
                  <Link to="/" className="underline underline-offset-4">
                    Browse products
                  </Link>
                </p>
              ) : (
                <div className="divide-y">
                  {data.orders.orders.map((order) => (
                    <Link
                      key={order.id}
                      to="/order/$id"
                      params={{ id: order.id }}
                      className="flex items-center justify-between py-2.5 text-sm hover:bg-muted/40"
                    >
                      <span>
                        <span className="block font-medium">
                          #{order.displayId}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {new Date(order.createdAt).toLocaleDateString()} ·{" "}
                          {order.paymentStatus.replaceAll("_", " ")}
                        </span>
                        {order.items.some((item) => item.isGiftcard) && (
                          <span className="block text-xs text-muted-foreground">
                            Includes gift cards — open to view codes
                          </span>
                        )}
                      </span>
                      <span className="font-medium">
                        {formatMoney(
                          order.total,
                          order.currencyCode,
                          locale ?? undefined,
                        )}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <AddressPanel
            addresses={data?.customer.addresses ?? []}
            onChange={() => void mutate()}
          />
        </div>
      )}
    </div>
  );
}

export const Route = createFileRoute("/_storefront/account")({
  head: () => ({ meta: [{ title: "Account" }] }),
  component: AccountPage,
});
