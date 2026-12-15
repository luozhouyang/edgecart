import { StoreIdentity } from "@/components/store/store-identity";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { UserAvatar } from "@/components/user/user-avatar";
import {
  AdminBootstrapError,
  useAdminBootstrap,
} from "@/hooks/use-admin-bootstrap";
import { getSession } from "@/server/session";
import {
  Link,
  Outlet,
  createFileRoute,
  redirect,
} from "@tanstack/react-router";
import {
  BadgePercent,
  Database,
  Filter,
  FolderTree,
  Gift,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  Package,
  Palette,
  Plug,
  Puzzle,
  ReceiptText,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  Truck,
  Users,
  Warehouse,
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
  const { ready, error, retry } = useAdminBootstrap();

  if (error) {
    return (
      <AdminBootstrapFailure
        error={error}
        onRetry={() => {
          void retry();
        }}
      />
    );
  }

  if (!ready) {
    return <AdminBootstrapLoading />;
  }

  return (
    <div className="min-h-screen bg-muted/20">
      <aside className="fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r bg-background">
        <div className="border-b p-4">
          <StoreIdentity />
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-4">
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
            to="/admin/products"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Package className="h-4 w-4" />
            Products
          </Link>
          <Link
            to="/admin/categories"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <FolderTree className="h-4 w-4" />
            Catalog
          </Link>
          <Link
            to="/admin/inventory"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Warehouse className="h-4 w-4" />
            Inventory
          </Link>
          <Link
            to="/admin/customers"
            activeOptions={{ exact: true }}
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Users className="h-4 w-4" />
            Customers
          </Link>
          <Link
            to="/admin/customers/segments"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={`${navClass} ml-4`}
          >
            <Filter className="h-4 w-4" />
            Segments
          </Link>
          <Link
            to="/admin/promotions"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <BadgePercent className="h-4 w-4" />
            Promotions
          </Link>
          <Link
            to="/admin/gift-cards"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Gift className="h-4 w-4" />
            Gift cards
          </Link>
          <Link
            to="/admin/fulfillment"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Truck className="h-4 w-4" />
            Shipping &amp; tax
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
            to="/admin/marketplace"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Plug className="h-4 w-4" />
            Marketplace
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
            to="/admin/themes"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Palette className="h-4 w-4" />
            Themes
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
            to="/admin/settings/store"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Settings className="h-4 w-4" />
            Store settings
          </Link>
          <Link
            to="/admin/settings/storage"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <HardDrive className="h-4 w-4" />
            Storage
          </Link>
          <Link
            to="/admin/settings/custom-data"
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <Database className="h-4 w-4" />
            Custom data
          </Link>
          <Link to="/" className={navClass}>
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

function AdminBootstrapLoading() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-foreground" />
    </div>
  );
}

function AdminBootstrapFailure({
  error,
  onRetry,
}: {
  error: Error;
  onRetry: () => void;
}) {
  const membershipRequired =
    error instanceof AdminBootstrapError &&
    error.code === "store_membership_required";

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            {membershipRequired ? "Store access required" : "Admin unavailable"}
          </CardTitle>
          <CardDescription>
            {membershipRequired
              ? "This deployment already has a store. Ask its owner to add you as a member."
              : error instanceof Error
                ? error.message
                : "The admin could not be loaded. Please try again."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-2">
            <Button onClick={onRetry}>Try again</Button>
            {membershipRequired ? (
              <Button
                variant="outline"
                onClick={() => {
                  window.location.assign("/login");
                }}
              >
                Switch account
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
