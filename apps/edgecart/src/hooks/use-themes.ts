import { useAdminRequest } from "@/hooks/use-admin-request";
import {
  AdminApiError,
  createAdminRequest,
  type AdminRequestOptions,
} from "@/lib/admin/api";
import type { ThemeValidationReport } from "@edgecart/theme-package";
import {
  parseThemeManifest,
  type ThemeManifest,
} from "@edgecart/theme-sdk";
import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRMutation from "swr/mutation";

type DateLike = string | number;

export interface ThemeBuiltinSummary {
  id: string;
  name: string;
  version: string;
}

/**
 * Serialized `theme_release` row. The admin API returns camelCase fields and
 * dates as ISO strings, so this is intentionally a local transport type rather
 * than the Drizzle row type from the server package.
 */
export interface ThemeRelease {
  id: string;
  storeId: string;
  themeId: string;
  version: string;
  manifest: Record<string, unknown>;
  templates: Record<string, unknown>;
  trustHash: string;
  manifestHash: string;
  bundleKey: string;
  bundleHash: string;
  signature: string | null;
  reviewStatus: string;
  publishedAt: DateLike;
  yankedAt: DateLike | null;
}

/** Serialized `theme_installation` row, camelCase. */
export interface ThemeInstallation {
  id: string;
  storeId: string;
  releaseId: string;
  previousReleaseId: string | null;
  themeId: string;
  version: string;
  previousVersion: string | null;
  status: string;
  grantedCapabilities: string[];
  trustHash: string;
  settings: Record<string, unknown>;
  draftSettings: Record<string, unknown> | null;
  templateOverrides: Record<string, unknown> | null;
  draftTemplateOverrides: Record<string, unknown> | null;
  installedBy: string | null;
  lastError: string | null;
  deletedAt: DateLike | null;
  createdAt: DateLike;
  updatedAt: DateLike;
}

export interface ThemeCatalogResponse {
  builtin: ThemeBuiltinSummary | null;
  releases: ThemeRelease[];
  installations: ThemeInstallation[];
  activeInstallationId: string | null;
}

export interface UploadThemeResult {
  release: ThemeRelease | null;
  report: ThemeValidationReport;
}

export interface ThemePreviewResult {
  token: string;
  url: string;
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

async function adminMutation<T>(
  storeId: string,
  path: string,
  options: AdminRequestOptions
): Promise<T> {
  try {
    return await createAdminRequest(storeId)<T>(path, options);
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
  const { storeId, request } = useAdminRequest();

  const { data, error, isLoading, mutate } = useSWR<
    ThemeCatalogResponse,
    AdminApiError
  >(
    storeId ? themeCatalogKey(storeId) : null,
    async () => {
      try {
        return await request!<ThemeCatalogResponse>("/themes");
      } catch (requestError) {
        throw asAdminApiError(requestError);
      }
    },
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
  run: (storeId: string, arg: TArg) => Promise<TResult>;
}

function useThemeMutation<TArg, TResult>({
  kind,
  run,
}: ThemeMutationOptions<TArg, TResult>) {
  const { storeId } = useAdminRequest();
  const revalidateThemes = useRevalidateThemes(storeId);
  const key: ThemeMutationKey | null = storeId
    ? [CATALOG_KEY, storeId, kind]
    : null;

  const mutation = useSWRMutation<
    TResult,
    AdminApiError,
    ThemeMutationKey | null,
    TArg
  >(key, async (mutationKey, { arg }) => run(mutationKey[1], arg), {
    onSuccess: () => revalidateThemes(),
  });

  return {
    trigger: mutation.trigger,
    isMutating: mutation.isMutating,
    error: mutation.error,
  };
}

interface ErrorBody {
  type?: string;
  message?: string;
  code?: string;
}

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function errorBodyFrom(payload: unknown): ErrorBody | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const body: ErrorBody = {};
  if (typeof record.type === "string") body.type = record.type;
  if (typeof record.message === "string") body.message = record.message;
  if (typeof record.code === "string") body.code = record.code;
  return body;
}

/**
 * Uploads a theme zip as a raw `application/zip` body. A 422 response still
 * carries a validation report, so it resolves instead of throwing and the UI
 * can render the grouped issues. Other failures become `AdminApiError`s.
 */
export function useUploadTheme() {
  const { storeId } = useAdminRequest();
  const revalidateThemes = useRevalidateThemes(storeId);
  const key: ThemeMutationKey | null = storeId
    ? [CATALOG_KEY, storeId, "upload"]
    : null;

  const mutation = useSWRMutation<
    UploadThemeResult,
    AdminApiError,
    ThemeMutationKey | null,
    File
  >(
    key,
    async (mutationKey, { arg: file }) => {
      const [, mutationStoreId] = mutationKey;
      const bytes = await file.arrayBuffer();
      let response: Response;
      try {
        response = await fetch("/api/themes/upload", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/zip",
            "x-store-id": mutationStoreId,
          },
          credentials: "include",
          body: bytes,
        });
      } catch (requestError) {
        throw asAdminApiError(requestError);
      }

      const payload = await readJsonBody(response);
      const record =
        typeof payload === "object" && payload !== null
          ? (payload as {
              release?: ThemeRelease;
              report?: ThemeValidationReport;
            })
          : {};

      if (response.status === 422 && record.report) {
        return { release: record.release ?? null, report: record.report };
      }
      if (!response.ok) {
        throw new AdminApiError(response.status, errorBodyFrom(payload));
      }
      if (!record.report) {
        throw new AdminApiError(response.status, {
          type: "invalid_response",
          message: "The upload response did not include a validation report.",
        });
      }
      return { release: record.release ?? null, report: record.report };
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
  const mutation = useThemeMutation<string, { installation: ThemeInstallation }>(
    {
      kind: "install",
      run: (storeId, releaseId) =>
        adminMutation<{ installation: ThemeInstallation }>(
          storeId,
          `/themes/${encodeURIComponent(releaseId)}/install`,
          { method: "POST" }
        ),
    }
  );

  return {
    installTheme: mutation.trigger,
    isInstalling: mutation.isMutating,
    error: mutation.error,
  };
}

export function useConsentTheme() {
  const mutation = useThemeMutation<string, { ok?: boolean }>({
    kind: "consent",
    run: (storeId, installationId) =>
      adminMutation<{ ok?: boolean }>(
        storeId,
        `/themes/${encodeURIComponent(installationId)}/consent`,
        { method: "POST" }
      ),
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
  const mutation = useThemeMutation<
    UpgradeThemeArgs,
    { installation: ThemeInstallation }
  >({
    kind: "upgrade",
    run: (storeId, arg) =>
      adminMutation<{ installation: ThemeInstallation }>(
        storeId,
        `/themes/${encodeURIComponent(arg.installationId)}/upgrade`,
        { method: "POST", body: { releaseId: arg.releaseId } }
      ),
  });

  return {
    upgradeTheme: mutation.trigger,
    isUpgrading: mutation.isMutating,
    error: mutation.error,
  };
}

export function useRollbackTheme() {
  const mutation = useThemeMutation<
    string,
    { installation: ThemeInstallation }
  >({
    kind: "rollback",
    run: (storeId, installationId) =>
      adminMutation<{ installation: ThemeInstallation }>(
        storeId,
        `/themes/${encodeURIComponent(installationId)}/rollback`,
        { method: "POST" }
      ),
  });

  return {
    rollbackTheme: mutation.trigger,
    isRollingBack: mutation.isMutating,
    error: mutation.error,
  };
}

export function useActivateTheme() {
  const mutation = useThemeMutation<string, { ok?: boolean }>({
    kind: "activate",
    run: (storeId, installationId) =>
      adminMutation<{ ok?: boolean }>(
        storeId,
        `/themes/${encodeURIComponent(installationId)}/activate`,
        { method: "POST" }
      ),
  });

  return {
    activateTheme: mutation.trigger,
    isActivating: mutation.isMutating,
    error: mutation.error,
  };
}

export function useDeactivateTheme() {
  const mutation = useThemeMutation<string, { ok?: boolean }>({
    kind: "deactivate",
    run: (storeId, installationId) =>
      adminMutation<{ ok?: boolean }>(
        storeId,
        `/themes/${encodeURIComponent(installationId)}/deactivate`,
        { method: "POST" }
      ),
  });

  return {
    deactivateTheme: mutation.trigger,
    isDeactivating: mutation.isMutating,
    error: mutation.error,
  };
}

export function useUninstallTheme() {
  const mutation = useThemeMutation<string, { ok?: boolean }>({
    kind: "uninstall",
    run: (storeId, installationId) =>
      adminMutation<{ ok?: boolean }>(
        storeId,
        `/themes/${encodeURIComponent(installationId)}`,
        { method: "DELETE" }
      ),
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
    { installation: ThemeInstallation }
  >({
    kind: "settings",
    run: (storeId, arg) =>
      adminMutation<{ installation: ThemeInstallation }>(
        storeId,
        `/themes/${encodeURIComponent(arg.installationId)}/settings`,
        {
          method: "PATCH",
          body: { settings: arg.settings, mode: arg.mode },
        }
      ),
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
    { installation: ThemeInstallation }
  >({
    kind: "templates",
    run: (storeId, arg) =>
      adminMutation<{ installation: ThemeInstallation }>(
        storeId,
        `/themes/${encodeURIComponent(arg.installationId)}/templates`,
        {
          method: "PUT",
          body: { templates: arg.templates, mode: arg.mode },
        }
      ),
  });

  return {
    saveThemeTemplates: mutation.trigger,
    isSavingTemplates: mutation.isMutating,
    error: mutation.error,
  };
}

export function useDiscardThemeDraft() {
  const mutation = useThemeMutation<
    string,
    { installation: ThemeInstallation }
  >({
    kind: "discard-draft",
    run: (storeId, installationId) =>
      adminMutation<{ installation: ThemeInstallation }>(
        storeId,
        `/themes/${encodeURIComponent(installationId)}/draft`,
        { method: "DELETE" }
      ),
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
  const mutation = useThemeMutation<PreviewThemeArgs, ThemePreviewResult>({
    kind: "preview",
    run: (storeId, arg) => {
      const query = arg.mode === "draft" ? "?mode=draft" : "";
      return adminMutation<ThemePreviewResult>(
        storeId,
        `/themes/${encodeURIComponent(arg.installationId)}/preview${query}`,
        { method: "POST" }
      );
    },
  });

  return {
    previewTheme: mutation.trigger,
    isPreviewing: mutation.isMutating,
    error: mutation.error,
  };
}
