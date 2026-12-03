import { useStorefrontCart } from "@/hooks/use-storefront-cart";
import { useStorefront } from "@/components/storefront/storefront-provider";
import { Link, Outlet } from "@tanstack/react-router";
import { ShoppingBag, Store, UserRound } from "lucide-react";

/**
 * Shared storefront chrome. Cart count comes from the same SWR key the cart
 * page reads, so updating a quantity anywhere refreshes the badge.
 */
export function StorefrontShell() {
  const { config, locale, setLocale } = useStorefront();
  const { cart } = useStorefrontCart();
  const locales = config.supported_locales ?? [];
  const itemCount =
    cart?.items.reduce((total, item) => total + item.quantity, 0) ?? 0;

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4">
          <Link to="/store" className="flex items-center gap-2 font-semibold">
            {config.store.logo_url ? (
              <img
                src={config.store.logo_url}
                alt=""
                className="h-7 w-7 rounded-md object-cover"
              />
            ) : (
              <Store className="h-5 w-5" />
            )}
            <span>{config.store.name}</span>
          </Link>

          <nav className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2 text-sm">
            {locales.length > 1 && (
              <select
                value={locale ?? locales[0]}
                onChange={(event) => setLocale(event.target.value)}
                aria-label="Language"
                className="h-8 rounded-md border bg-transparent px-2 text-xs text-muted-foreground"
              >
                {locales.map((code) => (
                  <option key={code} value={code}>
                    {code.toUpperCase()}
                  </option>
                ))}
              </select>
            )}
            <Link
              to="/store"
              className="text-muted-foreground transition-colors hover:text-foreground"
            >
              Products
            </Link>
            <Link
              to="/store/account"
              className="flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
            >
              <UserRound className="h-4 w-4" />
              Account
            </Link>
            <Link
              to="/store/cart"
              className="flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
            >
              <ShoppingBag className="h-4 w-4" />
              Cart
              {itemCount > 0 && (
                <span className="rounded-full bg-foreground px-1.5 py-0.5 text-[0.7rem] font-medium leading-none text-background">
                  {itemCount}
                </span>
              )}
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <Outlet />
      </main>

      <footer className="border-t py-6">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 text-xs text-muted-foreground">
          <span>
            {config.store.name} · Powered by EdgeCart
          </span>
          <Link to="/admin" className="hover:text-foreground">
            Admin
          </Link>
        </div>
      </footer>
    </div>
  );
}
