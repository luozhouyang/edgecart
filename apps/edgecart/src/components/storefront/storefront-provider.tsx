import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  createStorefrontApi,
  createStorefrontRequest,
  StorefrontApiError,
  type StorefrontApi,
  type StorefrontConfig,
  type StorefrontRequest,
} from "@/lib/storefront/api";
import {
  writeStorefrontLocaleCookie,
} from "@/lib/storefront/locale";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

interface StorefrontContextValue {
  config: StorefrontConfig;
  api: StorefrontApi;
  request: StorefrontRequest;
  currencyCode: string;
  locale: string | null;
  setLocale: (locale: string | null) => void;
}

const StorefrontContext = createContext<StorefrontContextValue | null>(null);

export function useStorefront(): StorefrontContextValue {
  const value = useContext(StorefrontContext);
  if (!value) {
    throw new Error("useStorefront must be used inside StorefrontProvider");
  }
  return value;
}

export function errorMessage<T>(error: T): string {
  if (error instanceof StorefrontApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong. Please try again.";
}

export function StorefrontProvider({
  initialConfig,
  initialLocale,
  children,
}: {
  initialConfig: StorefrontConfig;
  initialLocale: string | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const [localeChoice, setLocaleChoice] = useState<string | null>(initialLocale);
  const supportedLocales = initialConfig.supportedLocales;
  const locale =
    localeChoice && supportedLocales.includes(localeChoice)
      ? localeChoice
      : supportedLocales[0] ?? null;

  function setLocale(next: string | null) {
    setLocaleChoice(next);
    writeStorefrontLocaleCookie(next);
    if (typeof window !== "undefined") {
      if (next) {
        window.localStorage.setItem("edgecart.locale", next);
      } else {
        window.localStorage.removeItem("edgecart.locale");
      }
    }
    void router.invalidate();
  }

  const value = useMemo<StorefrontContextValue | null>(() => {
    if (!initialConfig.publishableKey) return null;
    const headers = locale ? { "x-medusa-locale": locale } : undefined;
    return {
      config: initialConfig,
      api: createStorefrontApi({
        publishableKey: initialConfig.publishableKey,
        headers,
      }),
      request: createStorefrontRequest({
        publishableKey: initialConfig.publishableKey,
        headers,
      }),
      currencyCode:
        initialConfig.defaultRegion?.currencyCode ??
        initialConfig.defaultCurrencyCode ??
        "usd",
      locale,
      setLocale,
    };
  }, [initialConfig, locale]);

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

export function StorefrontNotice({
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
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{body}</CardDescription>
        </CardHeader>
        {adminLink && (
          <CardContent className="text-center">
            <a
              href="/admin"
              className="text-sm font-medium underline underline-offset-4"
            >
              Open admin
            </a>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
