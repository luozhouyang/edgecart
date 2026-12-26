import {
  HeadContent,
  Scripts,
  createRootRoute,
  useRouterState,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import { RootNotFound } from "@/components/app/root-not-found";
import { ConfirmProvider } from "@/components/common/confirm-dialog";
import appCss from "../styles.css?url";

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
        <ConfirmProvider>{children}</ConfirmProvider>
        <Scripts />
      </body>
    </html>
  );
}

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
