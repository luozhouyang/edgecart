import { useAdminApi } from "@/hooks/use-admin-api";
import { AdminApiError } from "@/lib/admin/api";
import type {
  PluginCatalogDTO,
  PluginInstallationDTO,
  PluginInvocationDTO,
  PluginReleaseDTO,
  PluginSettings,
} from "@edgecart/contract";
import {
  parsePluginManifest,
  type PluginManifest,
  type PluginManifestInput,
} from "@edgecart/plugin-sdk";
import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRMutation from "swr/mutation";

const CATALOG_KEY = "admin-plugins";

export function pluginCatalogKey(storeId: string) {
  return [CATALOG_KEY, storeId] as const;
}

type PluginMutationKind = "install" | "toggle" | "settings" | "uninstall";
type PluginMutationKey = readonly [typeof CATALOG_KEY, string, PluginMutationKind];

function pluginMutationKey(
  storeId: string,
  kind: PluginMutationKind
): PluginMutationKey {
  return [CATALOG_KEY, storeId, kind];
}

function asAdminApiError<T>(error: T): AdminApiError {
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

async function runAdmin<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw asAdminApiError(error);
  }
}

export function usePluginCatalog() {
  const { storeId, api } = useAdminApi();

  const { data, error, isLoading, mutate } = useSWR<
    PluginCatalogDTO,
    AdminApiError
  >(
    storeId && api ? pluginCatalogKey(storeId) : null,
    () => runAdmin(() => api!.plugins.list()),
    { revalidateOnFocus: false }
  );

  return {
    releases: data?.pluginReleases ?? [],
    installations: data?.pluginInstallations ?? [],
    error,
    isLoading,
    mutate,
  };
}

export function usePluginInvocations(installId: string | null, limit = 50) {
  const { storeId, api } = useAdminApi();
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);

  const { data, error, isLoading, mutate } = useSWR<
    PluginInvocationDTO[],
    AdminApiError
  >(
    storeId && api && installId
      ? ["admin-plugin-invocations", storeId, installId, safeLimit]
      : null,
    () =>
      runAdmin(() => api!.plugins.listInvocations(installId!, safeLimit)),
    { revalidateOnFocus: false }
  );

  return {
    invocations: data ?? [],
    error,
    isLoading,
    mutate,
  };
}

/** Revalidates the shared catalog after any successful mutation. */
function useRevalidateCatalog(storeId: string | null) {
  const { mutate } = useSWRConfig();
  return useCallback(async () => {
    if (!storeId) {
      return;
    }
    await mutate(pluginCatalogKey(storeId));
  }, [mutate, storeId]);
}

export interface InstallPluginArgs {
  releaseId: string;
  trustHash: string;
  grantedCapabilities: string[];
}

export function useInstallPlugin() {
  const { storeId, api } = useAdminApi();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId && api ? pluginMutationKey(storeId, "install") : null;

  const mutation = useSWRMutation<
    PluginInstallationDTO,
    AdminApiError,
    PluginMutationKey | null,
    InstallPluginArgs
  >(
    key,
    (_mutationKey, { arg }) =>
      runAdmin(() =>
        api!.plugins.install({
          releaseId: arg.releaseId,
          trustHash: arg.trustHash,
          grantedCapabilities: arg.grantedCapabilities,
        })
      ),
    {
      onSuccess: () => revalidateCatalog(),
    }
  );

  return {
    install: mutation.trigger,
    isInstalling: mutation.isMutating,
    error: mutation.error,
  };
}

export interface SetPluginEnabledArgs {
  installationId: string;
  enabled: boolean;
}

export function useSetPluginEnabled() {
  const { storeId, api } = useAdminApi();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId && api ? pluginMutationKey(storeId, "toggle") : null;

  const mutation = useSWRMutation<
    PluginInstallationDTO,
    AdminApiError,
    PluginMutationKey | null,
    SetPluginEnabledArgs
  >(
    key,
    (_mutationKey, { arg }) =>
      runAdmin(() =>
        api!.plugins.setEnabled(arg.installationId, arg.enabled)
      ),
    {
      onSuccess: () => revalidateCatalog(),
    }
  );

  return {
    setEnabled: mutation.trigger,
    isToggling: mutation.isMutating,
    error: mutation.error,
  };
}

export interface UpdatePluginSettingsArgs {
  installationId: string;
  settings: PluginSettings;
}

export function useUpdatePluginSettings() {
  const { storeId, api } = useAdminApi();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId && api ? pluginMutationKey(storeId, "settings") : null;

  const mutation = useSWRMutation<
    PluginInstallationDTO,
    AdminApiError,
    PluginMutationKey | null,
    UpdatePluginSettingsArgs
  >(
    key,
    (_mutationKey, { arg }) =>
      runAdmin(() =>
        api!.plugins.updateSettings(arg.installationId, arg.settings)
      ),
    {
      onSuccess: () => revalidateCatalog(),
    }
  );

  return {
    updateSettings: mutation.trigger,
    isSaving: mutation.isMutating,
    error: mutation.error,
  };
}

export function useUninstallPlugin() {
  const { storeId, api } = useAdminApi();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId && api ? pluginMutationKey(storeId, "uninstall") : null;

  const mutation = useSWRMutation<
    PluginInstallationDTO,
    AdminApiError,
    PluginMutationKey | null,
    string
  >(
    key,
    (_mutationKey, { arg: installationId }) =>
      runAdmin(() => api!.plugins.uninstall(installationId)),
    {
      onSuccess: () => revalidateCatalog(),
    }
  );

  return {
    uninstall: mutation.trigger,
    isUninstalling: mutation.isMutating,
    error: mutation.error,
  };
}

/**
 * Parses a release manifest for display. Releases are validated at publish
 * time, but the admin must stay usable if an old row cannot be parsed, so
 * invalid manifests are reported as `null` instead of thrown.
 */
export function readPluginManifest(
  release: PluginReleaseDTO | null | undefined
): PluginManifest | null {
  if (!release) {
    return null;
  }
  try {
    return parsePluginManifest(release.manifest as unknown as PluginManifestInput);
  } catch {
    return null;
  }
}

/**
 * Explains why a release cannot be installed. The server enforces the same
 * rules; disabling the button here avoids a pointless round-trip.
 */
export function pluginInstallBlockReason(
  release: PluginReleaseDTO,
  manifest: PluginManifest | null
): string | null {
  if (release.yankedAt) {
    return "This release has been yanked and can no longer be installed.";
  }
  if (release.marketplaceRevokedAt) {
    return "This release was revoked by the marketplace and can no longer be installed.";
  }
  if (release.reviewStatus === "rejected") {
    return "This release was rejected in review.";
  }
  if (release.reviewStatus === "pending") {
    return "This release is awaiting review.";
  }
  if (!manifest) {
    return "This release has an invalid manifest.";
  }
  if (manifest.runtime !== "sandboxed") {
    return "Only sandboxed plugins can be installed through the plugin kernel.";
  }
  return null;
}
