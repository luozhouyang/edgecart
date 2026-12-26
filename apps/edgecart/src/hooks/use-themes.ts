import { useAdminApi } from "@/hooks/use-admin-api";
import { AdminApiError } from "@/lib/admin/api";
import type {
  AdminThemesResource,
  ThemeBuiltinSummaryDTO,
  ThemeCatalogDTO,
  ThemeInstallationDTO,
  ThemePreviewDTO,
  ThemeReleaseDTO,
} from "@edgecart/contract";
import type { ThemeValidationReport } from "@edgecart/theme-package";
import {
  parseThemeManifest,
  type ThemeManifest,
} from "@edgecart/theme-sdk";
import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRMutation from "swr/mutation";

export type ThemeBuiltinSummary = ThemeBuiltinSummaryDTO;
export type ThemeRelease = ThemeReleaseDTO;
export type ThemeInstallation = ThemeInstallationDTO;

export interface UploadThemeResult {
  release: ThemeRelease | null;
  report: ThemeValidationReport;
}

const CATALOG_KEY = "admin-themes";
const STOREFRONT_THEME_KEY = "storefront-theme";

export function themeCatalogKey(storeId: string) {
  return [CATALOG_KEY, storeId] as const;
}

type ThemeMutationKey = readonly [typeof CATALOG_KEY, string, string];

function asAdminApiError(error: unknown): AdminApiError {
  if (error instanceof AdminApiError) {
    return error;
  }
  return new AdminApiError(0, {
    type: "network_error",
    message:
      error instanceof Error && error.message
        ? error.message
        : "The request could not be completed.",
  });
}

async function runTheme<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw asAdminApiError(error);
  }
}

function useRevalidateThemes(storeId: string | null) {
  const { mutate } = useSWRConfig();
  return useCallback(async () => {
    if (!storeId) {
      return;
    }
    await Promise.all([
      mutate(themeCatalogKey(storeId)),
      mutate(STOREFRONT_THEME_KEY),
    ]);
  }, [mutate, storeId]);
}

/**
 * Loads the installed/built-in catalog for the current store. A missing store
 * keeps SWR idle and returns an empty catalog.
 */
export function useThemes() {
  const { storeId, api } = useAdminApi();

  const { data, error, isLoading, mutate } = useSWR<
    ThemeCatalogDTO,
    AdminApiError
  >(
    storeId && api ? themeCatalogKey(storeId) : null,
    () => runTheme(() => api!.themes.list()),
    { revalidateOnFocus: false }
  );

  return {
    builtin: data?.builtin ?? null,
    releases: data?.releases ?? [],
    installations: data?.installations ?? [],
    activeInstallationId: data?.activeInstallationId ?? null,
    error,
    isLoading,
    mutate,
  };
}

/**
 * Parses a release manifest for display. Releases are validated on upload, but
 * an old or hand-edited row must not crash the admin, so invalid manifests are
 * reported as `null`.
 */
export function readThemeManifest(
  release: ThemeRelease | null | undefined
): ThemeManifest | null {
  if (!release) {
    return null;
  }
  try {
    return parseThemeManifest(release.manifest);
  } catch {
    return null;
  }
}

interface ThemeMutationOptions<TArg, TResult> {
  kind: string;
  run: (themes: AdminThemesResource, arg: TArg) => Promise<TResult>;
}

function useThemeMutation<TArg, TResult>({
  kind,
  run,
}: ThemeMutationOptions<TArg, TResult>) {
  const { storeId, api } = useAdminApi();
  const revalidateThemes = useRevalidateThemes(storeId);
  const key: ThemeMutationKey | null =
    storeId && api ? [CATALOG_KEY, storeId, kind] : null;

  const mutation = useSWRMutation<
    TResult,
    AdminApiError,
    ThemeMutationKey | null,
    TArg
  >(
    key,
    (_mutationKey, { arg }) =>
      runTheme(() => run(api!.themes, arg)),
    {
      onSuccess: () => revalidateThemes(),
    }
  );

  return {
    trigger: mutation.trigger,
    isMutating: mutation.isMutating,
    error: mutation.error,
  };
}

/**
 * Uploads a theme zip as a raw `application/zip` body. A 422 response still
 * carries a validation report, so it resolves instead of throwing and the UI
 * can render the grouped issues. Other failures become `AdminApiError`s.
 */
export function useUploadTheme() {
  const { storeId, api } = useAdminApi();
  const revalidateThemes = useRevalidateThemes(storeId);
  const key: ThemeMutationKey | null =
    storeId && api ? [CATALOG_KEY, storeId, "upload"] : null;

  const mutation = useSWRMutation<
    UploadThemeResult,
    AdminApiError,
    ThemeMutationKey | null,
    File
  >(
    key,
    async (_mutationKey, { arg: file }) => {
      const bytes = await file.arrayBuffer();
      const result = await runTheme(() =>
        api!.themes.upload<ThemeValidationReport>(bytes)
      );
      if (!result.report) {
        throw new AdminApiError(200, {
          type: "invalid_response",
          message: "The upload response did not include a validation report.",
        });
      }
      return { release: result.release ?? null, report: result.report };
    },
    {
      onSuccess: () => revalidateThemes(),
    }
  );

  return {
    uploadTheme: mutation.trigger,
    isUploading: mutation.isMutating,
    error: mutation.error,
  };
}

export function useInstallTheme() {
  const mutation = useThemeMutation<string, ThemeInstallationDTO>({
    kind: "install",
    run: (themes, releaseId) => themes.install(releaseId),
  });

  return {
    installTheme: mutation.trigger,
    isInstalling: mutation.isMutating,
    error: mutation.error,
  };
}

export function useConsentTheme() {
  const mutation = useThemeMutation<string, void>({
    kind: "consent",
    run: (themes, installationId) => themes.consent(installationId),
  });

  return {
    consentTheme: mutation.trigger,
    isConsenting: mutation.isMutating,
    error: mutation.error,
  };
}

export interface UpgradeThemeArgs {
  installationId: string;
  releaseId: string;
}

export function useUpgradeTheme() {
  const mutation = useThemeMutation<UpgradeThemeArgs, ThemeInstallationDTO>({
    kind: "upgrade",
    run: (themes, arg) => themes.upgrade(arg.installationId, arg.releaseId),
  });

  return {
    upgradeTheme: mutation.trigger,
    isUpgrading: mutation.isMutating,
    error: mutation.error,
  };
}

export function useRollbackTheme() {
  const mutation = useThemeMutation<string, ThemeInstallationDTO>({
    kind: "rollback",
    run: (themes, installationId) => themes.rollback(installationId),
  });

  return {
    rollbackTheme: mutation.trigger,
    isRollingBack: mutation.isMutating,
    error: mutation.error,
  };
}

export function useActivateTheme() {
  const mutation = useThemeMutation<string, void>({
    kind: "activate",
    run: (themes, installationId) => themes.activate(installationId),
  });

  return {
    activateTheme: mutation.trigger,
    isActivating: mutation.isMutating,
    error: mutation.error,
  };
}

export function useDeactivateTheme() {
  const mutation = useThemeMutation<string, void>({
    kind: "deactivate",
    run: (themes, installationId) => themes.deactivate(installationId),
  });

  return {
    deactivateTheme: mutation.trigger,
    isDeactivating: mutation.isMutating,
    error: mutation.error,
  };
}

export function useUninstallTheme() {
  const mutation = useThemeMutation<string, void>({
    kind: "uninstall",
    run: (themes, installationId) => themes.uninstall(installationId),
  });

  return {
    uninstallTheme: mutation.trigger,
    isUninstalling: mutation.isMutating,
    error: mutation.error,
  };
}

export interface SaveThemeSettingsArgs {
  installationId: string;
  settings: Record<string, unknown>;
  mode: "draft" | "publish";
}

export function useSaveThemeSettings() {
  const mutation = useThemeMutation<
    SaveThemeSettingsArgs,
    ThemeInstallationDTO
  >({
    kind: "settings",
    run: (themes, arg) =>
      themes.updateSettings(arg.installationId, {
        settings: arg.settings,
        mode: arg.mode,
      }),
  });

  return {
    saveThemeSettings: mutation.trigger,
    isSaving: mutation.isMutating,
    error: mutation.error,
  };
}

export interface SaveThemeTemplatesArgs {
  installationId: string;
  templates: Record<string, unknown>;
  mode: "draft" | "publish";
}

export function useSaveThemeTemplates() {
  const mutation = useThemeMutation<
    SaveThemeTemplatesArgs,
    ThemeInstallationDTO
  >({
    kind: "templates",
    run: (themes, arg) =>
      themes.publishTemplates(arg.installationId, {
        templates: arg.templates,
        mode: arg.mode,
      }),
  });

  return {
    saveThemeTemplates: mutation.trigger,
    isSavingTemplates: mutation.isMutating,
    error: mutation.error,
  };
}

export function useDiscardThemeDraft() {
  const mutation = useThemeMutation<string, ThemeInstallationDTO>({
    kind: "discard-draft",
    run: (themes, installationId) => themes.discardDraft(installationId),
  });

  return {
    discardThemeDraft: mutation.trigger,
    isDiscardingDraft: mutation.isMutating,
    error: mutation.error,
  };
}

export interface PreviewThemeArgs {
  installationId: string;
  mode: "published" | "draft";
}

export function usePreviewTheme() {
  const mutation = useThemeMutation<PreviewThemeArgs, ThemePreviewDTO>({
    kind: "preview",
    run: (themes, arg) => themes.preview(arg.installationId, arg.mode),
  });

  return {
    previewTheme: mutation.trigger,
    isPreviewing: mutation.isMutating,
    error: mutation.error,
  };
}
