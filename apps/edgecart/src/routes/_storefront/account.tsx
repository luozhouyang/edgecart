import { useStorefront } from "@/components/storefront/storefront-provider";
import { formatMoney } from "@/lib/storefront/money";
import { signIn, signOut, signUp, useSession } from "@/lib/auth-client";
import type { CustomerDTO, OrderListResponse } from "@edgecart/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LogOut, UserRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/_storefront/account")({
  head: () => ({ meta: [{ title: "Account" }] }),
  component: AccountPage,
});

interface AccountData {
  customer: CustomerDTO;
  orders: OrderListResponse;
}

function AccountPage() {
  const { api, locale } = useStorefront();
  const { data: session, isPending } = useSession();
  const signedIn = Boolean(session?.user);
  const { data, error, mutate, isLoading } = useSWR<AccountData>(
    signedIn ? ["store-account", session?.user.id] : null,
    async () => {
      // Ensure the buyer record exists before reading orders/addresses.
      await api.customers.ensure();
      const customer = await api.customers.get();
      if (!customer) {
        throw new Error("Customer account not found");
      }
      const orders = await api.orders.list({ limit: 20 });
      return { customer, orders };
    },
    { revalidateOnFocus: false }
  );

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
          <p className="text-sm text-muted-foreground">
            {session?.user.email}
          </p>
        </div>
        <button
          type="button"
          onClick={async () => {
            await signOut();
            window.location.reload();
          }}
          className="inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm"
        >
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {error instanceof Error ? error.message : "Could not load account."}
        </div>
      )}

      {isLoading && !data ? (
        <div className="h-40 animate-pulse rounded-xl bg-muted" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border bg-card p-5">
            <h2 className="text-base font-semibold">Orders</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Open an order to view purchased gift cards and their codes.
            </p>
            {!data || data.orders.orders.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">
                No orders yet.{" "}
                <Link to="/" className="underline underline-offset-4">
                  Browse products
                </Link>
              </p>
            ) : (
              <div className="mt-3 divide-y">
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
                      {formatMoney(order.total, order.currencyCode, locale ?? undefined)}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <AddressPanel
            addresses={data?.customer.addresses ?? []}
            onChange={() => void mutate()}
          />
        </div>
      )}
    </div>
  );
}

function AddressPanel({
  addresses,
  onChange,
}: {
  addresses: CustomerDTO["addresses"];
  onChange: () => void;
}) {
  const { api } = useStorefront();
  const [open, setOpen] = useState(false);
  const [address1, setAddress1] = useState("");
  const [city, setCity] = useState("");
  const [country, setCountry] = useState("US");
  const [postal, setPostal] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function addAddress(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await api.customers.addresses.create({
        address1: address1.trim(),
        city: city.trim(),
        countryCode: country.trim().toLowerCase(),
        postalCode: postal.trim() || undefined,
        isDefaultShipping: addresses.length === 0,
        isDefaultBilling: addresses.length === 0,
      });
      setAddress1("");
      setCity("");
      setPostal("");
      setOpen(false);
      onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save address.");
    }
  }

  async function removeAddress(id: string) {
    setError(null);
    try {
      await api.customers.addresses.delete(id);
      onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove address.");
    }
  }

  return (
    <section className="rounded-xl border bg-card p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Addresses</h2>
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          className="text-sm underline underline-offset-4"
        >
          {open ? "Cancel" : "Add address"}
        </button>
      </div>

      {error && (
        <p className="mt-2 text-sm text-destructive">{error}</p>
      )}

      {open && (
        <form onSubmit={addAddress} className="mt-3 space-y-2">
          <input
            value={address1}
            onChange={(event) => setAddress1(event.target.value)}
            placeholder="Address"
            required
            className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
          />
          <div className="flex gap-2">
            <input
              value={city}
              onChange={(event) => setCity(event.target.value)}
              placeholder="City"
              required
              className="h-9 flex-1 rounded-md border bg-transparent px-2 text-sm"
            />
            <input
              value={country}
              onChange={(event) => setCountry(event.target.value)}
              placeholder="US"
              required
              className="h-9 w-20 rounded-md border bg-transparent px-2 text-sm uppercase"
            />
            <input
              value={postal}
              onChange={(event) => setPostal(event.target.value)}
              placeholder="ZIP"
              className="h-9 w-24 rounded-md border bg-transparent px-2 text-sm"
            />
          </div>
          <button
            type="submit"
            className="rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background"
          >
            Save address
          </button>
        </form>
      )}

      {addresses.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No addresses yet.</p>
      ) : (
        <ul className="mt-3 divide-y">
          {addresses.map((address) => (
            <li
              key={address.id}
              className="flex items-start justify-between py-2.5 text-sm"
            >
              <span>
                <span className="block">
                  {address.address1}
                  {address.address2 ? `, ${address.address2}` : ""}
                </span>
                <span className="text-xs text-muted-foreground">
                  {[address.city, address.postalCode, address.countryCode]
                    .filter(Boolean)
                    .join(", ")}
                  {address.isDefaultShipping ? " · default" : ""}
                </span>
              </span>
              <button
                type="button"
                onClick={() => removeAddress(address.id)}
                className="text-xs text-muted-foreground hover:text-destructive"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SignInPanel() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "signin") {
        const result = await signIn.email({ email, password });
        if (result.error) {
          if (
            result.error.message === "EMAIL_NOT_VERIFIED" ||
            result.error.code === "EMAIL_NOT_VERIFIED"
          ) {
            window.location.href = `/verify-email?email=${encodeURIComponent(
              email
            )}&redirect=/account`;
            return;
          }
          setError(result.error.message || "Sign in failed");
        } else {
          window.location.reload();
        }
      } else {
        const result = await signUp.email({
          email,
          password,
          name,
          callbackURL: "/account",
        });
        if (result.error) {
          setError(result.error.message || "Sign up failed");
        } else {
          setNotice(
            "Check your email to verify the account, then sign in here."
          );
        }
      }
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md">
      <div className="rounded-xl border bg-card p-6">
        <div className="flex items-center gap-2">
          <UserRound className="h-5 w-5" />
          <h1 className="text-xl font-semibold">
            {mode === "signin" ? "Sign in" : "Create an account"}
          </h1>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Sign in to see your orders and save addresses.
        </p>

        <form onSubmit={submit} className="mt-5 space-y-3">
          {mode === "signup" && (
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Full name"
              required
              autoComplete="name"
              className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
            />
          )}
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Email"
            required
            autoComplete="email"
            className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
          />
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Password"
            required
            autoComplete={
              mode === "signin" ? "current-password" : "new-password"
            }
            className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
          {notice && <p className="text-sm text-emerald-700">{notice}</p>}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-md bg-foreground py-2 text-sm font-medium text-background disabled:opacity-50"
          >
            {busy
              ? "Working…"
              : mode === "signin"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>

        <button
          type="button"
          onClick={() => {
            setMode((current) =>
              current === "signin" ? "signup" : "signin"
            );
            setError(null);
            setNotice(null);
          }}
          className="mt-4 w-full text-center text-sm underline underline-offset-4"
        >
          {mode === "signin"
            ? "No account yet? Create one"
            : "Already have an account? Sign in"}
        </button>
      </div>
    </div>
  );
}
