import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";

export function NotFound(_props: ThemeSectionProps) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-20 text-center">
      <p className="text-sm font-medium text-muted-foreground">404</p>
      <h1 className="text-2xl font-semibold tracking-tight">
        Page not found
      </h1>
      <p className="max-w-md text-sm text-muted-foreground">
        The page you are looking for does not exist or has moved.
      </p>
      <Link
        to="/"
        className="inline-flex items-center gap-1 text-sm font-medium underline underline-offset-4"
      >
        <ChevronLeft className="h-4 w-4" />
        Back to products
      </Link>
    </div>
  );
}
