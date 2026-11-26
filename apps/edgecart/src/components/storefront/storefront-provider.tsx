import {
  createStorefrontRequest,
  fetchStorefrontConfig,
  StorefrontApiError,
  type StorefrontConfig,
  type StorefrontRequest,
} from "@/lib/storefront/api";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import useSWR from "swr";

interface StorefrontContextValue {
  config: StorefrontConfig;
  request: StorefrontRequest;
  currencyCode: string;
}

const StorefrontContext = createContext<StorefrontContextValue | null>(null);

export function useStorefront(): StorefrontContextValue {
  const value = useContext(StorefrontContext);
  if (!value) {
    throw new Error("useStorefront must be used inside StorefrontProvider");
  }
  return value;
}

export function errorMessage(error: unknown): string {
  if (error instanceof StorefrontApiError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Something went wrong. Please try again.";
}

/**
 * Loads the deployment's storefront configuration once and exposes an
 * authenticated request helper. The provider is deliberately client-side:
 * the publishable API key and the cart both live in the browser.
 */
export function StorefrontProvider({ children }: { children: ReactNode }) {
  const { data, error, isLoading } = useSWR<StorefrontConfig>(
    "storefront-config",
    () => fetchStorefrontConfig(),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const value = useMemo<StorefrontContextValue | null>(() => {
    if (!data || !data.publishable_key) {
      return null;
    }
    return {
      config: data,
      request: createStorefrontRequest(data.publishable_key),
      currencyCode:
        data.default_region?.currency_code ??
        data.default_currency_code ??
        "usd",
    };
  }, [data]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <StorefrontNotice
        title="Storefront unavailable"
        body={errorMessage(error)}
      />
    );
  }

  if (!data) {
    return null;
  }

  if (!value) {
    return (
      <StorefrontNotice
        title="Storefront is not configured"
        body="This deployment has no publishable API key yet. Sign in to the admin, open your store, and create a publishable key to start selling."
        adminLink
      />
    );
  }

  return (
    <StorefrontContext.Provider value={value}>
      {children}
    </StorefrontContext.Provider>
  );
}

function StorefrontNotice({
  title,
  body,
  adminLink,
}: {
  title: string;
  body: string;
  adminLink?: boolean;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md rounded-xl border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{body}</p>
        {adminLink && (
          <a
            href="/admin"
            className="mt-4 inline-block text-sm font-medium underline underline-offset-4"
          >
            Open admin
          </a>
        )}
      </div>
    </div>
  );
}
