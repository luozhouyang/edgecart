import { AdminHeader } from "@/components/admin/admin-header";
import { StoreIdentity } from "@/components/store/store-identity";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
  ChevronDown,
  Filter,
  FolderTree,
  Gift,
  KeyRound,
  LayoutDashboard,
  Package,
  Percent,
  Puzzle,
  ReceiptText,
  Users,
  UsersRound,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";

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

type AdminNavTo =
  | "/admin"
  | "/admin/orders"
  | "/admin/products"
  | "/admin/categories"
  | "/admin/inventory"
  | "/admin/customers"
  | "/admin/customers/groups"
  | "/admin/customers/segments"
  | "/admin/promotions"
  | "/admin/discount-rules"
  | "/admin/gift-cards"
  | "/admin/themes"
  | "/admin/plugins"
  | "/admin/plugin-registry";

interface AdminNavItem {
  to: AdminNavTo;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
}

interface AdminNavSection {
  id: string;
  label: string;
  items: AdminNavItem[];
}

function getMainNavSections(isPlatformAdmin: boolean): AdminNavSection[] {
  return [
  {
    id: "commerce",
    label: "Commerce",
    items: [
      { to: "/admin/orders", label: "Orders", icon: ReceiptText },
      { to: "/admin/products", label: "Products", icon: Package },
      { to: "/admin/categories", label: "Catalog", icon: FolderTree },
      { to: "/admin/inventory", label: "Inventory", icon: Warehouse },
    ],
  },
  {
    id: "customers",
    label: "Customers",
    items: [
      { to: "/admin/customers", label: "Customers", icon: Users, exact: true },
      {
        to: "/admin/customers/groups",
        label: "Groups",
        icon: UsersRound,
      },
      {
        to: "/admin/customers/segments",
        label: "Segments",
        icon: Filter,
      },
    ],
  },
  {
    id: "growth",
    label: "Growth",
    items: [
      { to: "/admin/promotions", label: "Promotions", icon: BadgePercent },
      {
        to: "/admin/discount-rules",
        label: "Discount rules",
        icon: Percent,
      },
      { to: "/admin/gift-cards", label: "Gift cards", icon: Gift },
    ],
  },
  {
    id: "extensions",
    label: "Extensions",
    items: [
      { to: "/admin/plugins", label: "Plugins", icon: Puzzle },
      ...(isPlatformAdmin
        ? [
            {
              to: "/admin/plugin-registry" as const,
              label: "Plugin registry",
              icon: KeyRound,
            },
          ]
        : []),
    ],
  },
    ];
}

function AdminNavGroup({ section }: { section: AdminNavSection }) {
  return (
    <Collapsible
      defaultOpen
      className="group/collapsible flex flex-col gap-1"
    >
      <div role="group" aria-label={section.label} className="contents">
        <CollapsibleTrigger className="flex h-8 w-full items-center justify-between rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <span>{section.label}</span>
          <ChevronDown className="h-4 w-4 transition-transform group-data-open/collapsible:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-0.5">
          {section.items.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={item.exact ? { exact: true } : undefined}
                activeProps={{
                  className: "bg-accent text-accent-foreground",
                }}
              className={navClass}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </Link>
            );
          })}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

function AdminLayout() {
  const { ready, error, retry, isPlatformAdmin } = useAdminBootstrap();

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
        <div
          data-slot="admin-sidebar-header"
          className="flex h-(--admin-header-height) shrink-0 items-center border-b p-2"
        >
          <StoreIdentity />
        </div>

        <nav className="flex-1 space-y-2 overflow-y-auto p-4">
          <Link
            to="/admin"
            activeOptions={{ exact: true }}
            activeProps={{ className: "bg-accent text-accent-foreground" }}
            className={navClass}
          >
            <LayoutDashboard className="h-4 w-4" />
            Dashboard
          </Link>
          {getMainNavSections(isPlatformAdmin).map((section) => (
            <Fragment key={section.id}>
              <div
                role="separator"
                className="mx-2 my-1 h-px bg-border"
              />
              <AdminNavGroup section={section} />
            </Fragment>
          ))}
        </nav>

        <div
          data-slot="admin-sidebar-footer"
          className="flex h-(--admin-header-height) shrink-0 items-center border-t p-2"
        >
          <UserAvatar />
        </div>
      </aside>

      <div className="ml-64 flex min-h-screen flex-col">
        <AdminHeader />
        <main className="flex-1">
          <Outlet />
        </main>
      </div>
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
