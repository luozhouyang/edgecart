"use client";

import { LanguageSelect } from "@/components/language-select";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCurrentStore } from "@/hooks/use-stores";
import {
  readStorefrontLocaleCookie,
  writeStorefrontLocaleCookie,
} from "@/lib/storefront/locale";
import { Link } from "@tanstack/react-router";
import { Moon, Settings, Sun } from "lucide-react";
import { useEffect, useState } from "react";

const THEME_STORAGE_KEY = "edgecart.theme";
const LOCALE_STORAGE_KEY = "edgecart.locale";

type ThemeMode = "light" | "dark";

function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeMode>("light");

  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    const resolved: ThemeMode =
      stored === "dark" || stored === "light"
        ? stored
        : window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    setTheme(resolved);
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }, []);

  function toggleTheme() {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    setTheme(next);
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
    document.documentElement.classList.toggle("dark", next === "dark");
  }

  const label =
    theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      data-slot="theme-toggle"
      onClick={toggleTheme}
    >
      {theme === "dark" ? (
        <Sun className="h-4 w-4" />
      ) : (
        <Moon className="h-4 w-4" />
      )}
    </Button>
  );
}

function LanguageSwitcher() {
  const { currentStore } = useCurrentStore();
  const supportedLocales = currentStore?.supportedLocales ?? [];
  const localeCodes = supportedLocales.map((entry) => entry.localeCode);
  const localeKey = localeCodes.join(",");
  const fallbackLocale =
    supportedLocales.find((entry) => entry.isDefault)?.localeCode ??
    localeCodes[0] ??
    "";
  const [locale, setLocale] = useState(fallbackLocale);

  useEffect(() => {
    if (localeCodes.length === 0) {
      setLocale("");
      return;
    }
    const stored =
      readStorefrontLocaleCookie() ??
      window.localStorage.getItem(LOCALE_STORAGE_KEY);
    const next =
      stored && localeCodes.includes(stored) ? stored : fallbackLocale;
    setLocale(next);
    document.documentElement.lang = next;
  }, [localeKey]);

  if (localeCodes.length === 0) {
    return null;
  }

  function selectLocale(next: string) {
    setLocale(next);
    writeStorefrontLocaleCookie(next);
    window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    document.documentElement.lang = next;
  }

  return (
    <LanguageSelect
      value={locale}
      locales={localeCodes}
      onValueChange={selectLocale}
    />
  );
}

export function AdminHeader() {
  return (
    <header
      data-slot="admin-header"
      className="sticky top-0 z-30 flex h-(--admin-header-height) shrink-0 items-center justify-end gap-2 border-b bg-background/95 px-6 backdrop-blur"
    >
      <ThemeToggle />
      <LanguageSwitcher />
      <Link
        to="/admin/settings"
        aria-label="Settings"
        title="Settings"
        data-slot="admin-settings-link"
        className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
      >
        <Settings className="h-4 w-4" />
      </Link>
    </header>
  );
}
