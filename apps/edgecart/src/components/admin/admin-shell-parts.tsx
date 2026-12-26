import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminBootstrapError } from "@/hooks/use-admin-bootstrap";
import { Link } from "@tanstack/react-router";
import {
  BadgePercent,
  ChevronDown,
  Filter,
  FolderTree,
  Gift,
  KeyRound,
  Package,
  Percent,
  Puzzle,
  ReceiptText,
  Users,
  UsersRound,
  Warehouse,
  type LucideIcon,
} from "lucide-react";

export const navClass =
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

export function getMainNavSections(isPlatformAdmin: boolean): AdminNavSection[] {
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

export function AdminNavGroup({ section }: { section: AdminNavSection }) {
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
export function AdminBootstrapLoading() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <Skeleton className="h-8 w-8 rounded-full" />
    </div>
  );
}

export function AdminBootstrapFailure({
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
