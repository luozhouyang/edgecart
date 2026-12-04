import { useStorefront } from "@/components/storefront/storefront-provider";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";

export function SiteFooter(_props: ThemeSectionProps) {
  const { config } = useStorefront();

  return (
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
  );
}
