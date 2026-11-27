import { StoreSelector } from "@/components/store/store-selector";
import { UserAvatar } from "@/components/user/user-avatar";
import { getSession } from "@/server/session";
import {
  Link,
  Outlet,
  createFileRoute,
  redirect,
} from "@tanstack/react-router";
import {
  KeyRound,
  LayoutDashboard,
  Puzzle,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  ReceiptText,
} from "lucide-react";

export const Route = createFileRoute("/admin")({
  head: () => ({ meta: [{ title: "Admin — EdgeCart" }] }),
  beforeLoad: async () => {
    const session = await getSession();
    if (!session) {
      throw redirect({ to: "/login" });
    }
    return { session };
  },
  component: AdminLayout,
});

const navClass =
  "flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground";

function AdminLayout() {
  return (
    <div className="min-h-screen bg-muted/20">
      <aside className="fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r bg-background">
        <div className="border-b p-4">
          <StoreSelector />
        </div>

        <nav className="flex-1 space-y-1 p-4">
          <Link
            to="/admin"
            activeOptions={{ exact: true }}
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <LayoutDashboard className="h-4 w-4" />
            Dashboard
          </Link>
          <Link
            to="/admin/orders"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <ReceiptText className="h-4 w-4" />
            Orders
          </Link>
          <Link
            to="/admin/plugins"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Puzzle className="h-4 w-4" />
            Plugins
          </Link>
          <Link
            to="/admin/plugin-registry"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <KeyRound className="h-4 w-4" />
            Plugin registry
          </Link>
          <Link
            to="/admin/merchant-rules"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <SlidersHorizontal className="h-4 w-4" />
            Merchant rules
          </Link>
          <Link
            to="/admin/stores"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Store className="h-4 w-4" />
            Stores
          </Link>
          <Link to="/store" className={navClass}>
            <ShoppingBag className="h-4 w-4" />
            Storefront
          </Link>
        </nav>

        <div className="border-t p-4">
          <UserAvatar />
        </div>
      </aside>

      <main className="ml-64">
        <Outlet />
      </main>
    </div>
  );
}
