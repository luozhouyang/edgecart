import {
  HeadContent,
  Scripts,
  createRootRoute,
  useRouterState,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import appCss from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "EdgeCart" },
      {
        name: "description",
        content: "EdgeCart commerce admin and storefront",
      },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  shellComponent: RootDocument,
  notFoundComponent: RootNotFound,
});

function RootNotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md rounded-xl border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you are looking for does not exist or has moved.
        </p>
        <a
          href="/"
          className="mt-4 inline-block text-sm font-medium underline underline-offset-4"
        >
          Back to the store
        </a>
      </div>
    </main>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  const locale = useRouterState({
    select: (state) => {
      const context = state.matches[state.matches.length - 1]?.context as
        | { storefront?: { locale?: string | null } }
        | undefined;
      return context?.storefront?.locale ?? "en";
    },
  });

  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="font-sans antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
