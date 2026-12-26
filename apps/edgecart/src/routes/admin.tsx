import { AdminHeader } from "@/components/admin/admin-header";
import {
  AdminBootstrapFailure,
  AdminBootstrapLoading,
  AdminNavGroup,
  getMainNavSections,
  navClass,
} from "@/components/admin/admin-shell-parts";
import { StoreIdentity } from "@/components/store/store-identity";
import { Separator } from "@/components/ui/separator";
import { UserAvatar } from "@/components/user/user-avatar";
import { useAdminBootstrap } from "@/hooks/use-admin-bootstrap";
import { getSession } from "@/server/session";
import { createFileRoute, Link, Outlet, redirect } from "@tanstack/react-router";
import { LayoutDashboard } from "lucide-react";
import { Fragment } from "react";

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
              <Separator className="mx-2 my-1" />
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
