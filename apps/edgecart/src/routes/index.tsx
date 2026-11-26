import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, ShieldCheck, ShoppingBag, Store } from "lucide-react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [{ title: "EdgeCart — commerce on Cloudflare" }],
  }),
  component: StorefrontHome,
});

function StorefrontHome() {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <Link to="/" className="flex items-center gap-2 font-semibold">
            <ShoppingBag className="h-5 w-5" />
            EdgeCart
          </Link>
          <nav className="flex items-center gap-3 text-sm">
            <Link to="/login" className="text-muted-foreground hover:text-foreground">
              Sign in
            </Link>
            <Link to="/admin" className={buttonVariants({ size: "sm" })}>
              Admin
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-16">
        <section className="grid gap-10 lg:grid-cols-[1.2fr_0.8fr] lg:items-center">
          <div>
            <p className="mb-3 text-sm font-medium uppercase tracking-widest text-muted-foreground">
              Commerce on Cloudflare
            </p>
            <h1 className="max-w-2xl text-4xl font-bold tracking-tight sm:text-6xl">
              One Worker. Admin and storefront, server-rendered.
            </h1>
            <p className="mt-5 max-w-xl text-lg text-muted-foreground">
              EdgeCart runs on TanStack Start and D1. The storefront is SSR,
              the admin is protected, and both share one commerce contract.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link to="/store" className={buttonVariants({ size: "lg" })}>
                Shop the storefront <ArrowRight className="ml-2 h-4 w-4" />
              </Link>
              <Link
                to="/admin"
                className={buttonVariants({ variant: "outline", size: "lg" })}
              >
                Open admin
              </Link>
              <Link
                to="/login"
                className={buttonVariants({ variant: "outline", size: "lg" })}
              >
                Sign in
              </Link>
            </div>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>What is live</CardTitle>
              <CardDescription>
                Phase 0 commerce core, migrated to TanStack Start.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p className="flex items-center gap-2">
                <Store className="h-4 w-4" /> Multi-tenant stores with membership
              </p>
              <p className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4" /> Better Auth on D1
              </p>
              <p className="flex items-center gap-2">
                <ShoppingBag className="h-4 w-4" /> Store/Region/Currency APIs
              </p>
            </CardContent>
          </Card>
        </section>
      </main>
    </div>
  );
}
