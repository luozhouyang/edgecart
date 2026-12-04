import { baselineTheme } from "@/lib/theme/baseline-manifest";
import {
  baselineSettings,
  baselineTemplates,
} from "@/lib/theme/baseline-templates";
import type { ActiveTheme } from "@edgecart/theme-runtime";

export const baselineActiveTheme: ActiveTheme = {
  source: "builtin",
  installationId: null,
  releaseId: null,
  themeId: baselineTheme.id,
  version: baselineTheme.version,
  manifest: baselineTheme,
  settings: baselineSettings,
  templates: baselineTemplates,
  assetBaseUrl: "",
};
