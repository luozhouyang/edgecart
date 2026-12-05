import type { StorefrontConfig } from "@edgecart/contract";
import type { ActiveTheme } from "@edgecart/theme-runtime";

export type StorefrontPreview =
  | { status: "published" | "draft"; installationId: string }
  | { status: "expired" }
  | { status: "unavailable" };

export interface StorefrontBootstrap {
  config: StorefrontConfig;
  theme: ActiveTheme;
  engineEnabled: boolean;
  locale: string | null;
  preview: StorefrontPreview | null;
  themeFallback: boolean;
  /**
   * Short-lived signed context so page-data server functions can reuse the
   * config/auth work already done by bootstrap. Null when signing is
   * unavailable; page data then falls back to its own database reads.
   */
  readContext: string | null;
}

export class StorefrontPreviewError extends Error {
  constructor(message = "Preview link is invalid or expired") {
    super(message);
    this.name = "StorefrontPreviewError";
  }
}

export class StorefrontNotConfiguredError extends Error {
  constructor(message = "This deployment does not have an active store yet.") {
    super(message);
    this.name = "StorefrontNotConfiguredError";
  }
}
