import { Link, createFileRoute } from "@tanstack/react-router";
import {
  ChevronRight,
  Database,
  HardDrive,
  ListChecks,
  Package,
  Palette,
  Settings,
  Truck,
  type LucideIcon,
} from "lucide-react";

export const Route = createFileRoute("/admin/settings/")({
  head: () => ({ meta: [{ title: "Settings — EdgeCart" }] }),
  component: SettingsPage,
});

type SettingsLink =
  | "/admin/settings/store"
  | "/admin/themes"
  | "/admin/fulfillment"
  | "/admin/settings/custom-data"
  | "/admin/settings/storage"
  | "/admin/marketplace"
  | "/admin/checkout-rules";

interface SettingsItem {
  to: SettingsLink;
  label: string;
  description: string;
  icon: LucideIcon;
}

const settingsItems: SettingsItem[] = [
  {
    to: "/admin/settings/store",
    label: "Store settings",
    description: "Store identity, logo, domain, timezone, status and locales.",
    icon: Settings,
  },
  {
    to: "/admin/themes",
    label: "Themes",
    description: "Install, preview, activate and manage storefront themes.",
    icon: Palette,
  },
  {
    to: "/admin/fulfillment",
    label: "Shipping & tax",
    description: "Shipping options, fulfillment settings and tax configuration.",
    icon: Truck,
  },
  {
    to: "/admin/settings/custom-data",
    label: "Custom data",
    description: "Metafield definitions and custom metadata for your catalog.",
    icon: Database,
  },
   {
     to: "/admin/settings/storage",
     label: "Storage",
     description: "Inspect uploaded files and manage stored assets.",
     icon: HardDrive,
   },
  {
    to: "/admin/marketplace",
    label: "Marketplace",
    description: "Connect the plugin marketplace and manage plugin updates.",
    icon: Package,
  },
  {
    to: "/admin/checkout-rules",
    label: "Checkout rules",
    description: "Control which carts are allowed to complete checkout.",
    icon: ListChecks,
  },
];

function SettingsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6 p-8">
      <div>
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage your store, storefront, data, and storage configuration.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {settingsItems.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-label={item.label}
              className="group flex items-start gap-4 rounded-lg border bg-card p-5 transition-colors hover:bg-muted/50"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground group-hover:bg-background group-hover:text-foreground">
                <Icon className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{item.label}</span>
                <span className="mt-1 block text-sm text-muted-foreground">
                  {item.description}
                </span>
              </span>
              <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
            </Link>
          );
        })}
      </div>
    </div>
  );
}
