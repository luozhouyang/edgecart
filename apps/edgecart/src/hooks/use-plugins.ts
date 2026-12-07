import { useAdminRequest } from "@/hooks/use-admin-request";
import {
  AdminApiError,
  createAdminRequest,
  type AdminRequestOptions,
} from "@/lib/admin/api";
import type { PluginInvocationDTO, PluginSettings } from "@edgecart/contract";
import type {
  PluginInstallationRpc,
  PluginReleaseRpc,
} from "@edgecart/plugin-runtime";
import { parsePluginManifest, type PluginManifest } from "@edgecart/plugin-sdk";
import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRMutation from "swr/mutation";

export interface PluginCatalogResponse {
  pluginReleases: PluginReleaseRpc[];
  pluginInstallations: PluginInstallationRpc[];
}

export interface PluginInvocationsResponse {
  pluginInvocations: PluginInvocationDTO[];
}

interface PluginInstallationResponse {
  pluginInstallation: PluginInstallationRpc;
}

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

/**
 * Normalizes transport failures so callers only have to understand
 * `AdminApiError`, mirroring HTTP errors produced by `createAdminRequest`.
 */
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

export function usePluginCatalog() {
  const { storeId, request } = useAdminRequest();

  const { data, error, isLoading, mutate } = useSWR<
    PluginCatalogResponse,
    AdminApiError
  >(
    storeId ? pluginCatalogKey(storeId) : null,
    async () => {
      try {
        return await request!<PluginCatalogResponse>("/plugins");
      } catch (requestError) {
        throw asAdminApiError(requestError);
      }
    },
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

export function usePluginInvocations(
  installId: string | null,
  limit = 50
) {
  const { storeId, request } = useAdminRequest();
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);

  const { data, error, isLoading, mutate } = useSWR<
    PluginInvocationsResponse,
    AdminApiError
  >(
    storeId && installId
      ? ["admin-plugin-invocations", storeId, installId, safeLimit]
      : null,
    async () => {
      try {
        return await request!<PluginInvocationsResponse>(
          `/plugins/installs/${encodeURIComponent(installId!)}/invocations?limit=${safeLimit}`
        );
      } catch (requestError) {
        throw asAdminApiError(requestError);
      }
    },
    { revalidateOnFocus: false }
  );

  return {
    invocations: data?.pluginInvocations ?? [],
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
  const { storeId } = useAdminRequest();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId ? pluginMutationKey(storeId, "install") : null;

  const mutation = useSWRMutation<
    PluginInstallationRpc,
    AdminApiError,
    PluginMutationKey | null,
    InstallPluginArgs
  >(
    key,
    async (mutationKey, { arg }) => {
      const response = await adminMutation<PluginInstallationResponse>(
        mutationKey[1],
        "/plugins/installs",
        {
          method: "POST",
          body: {
            releaseId: arg.releaseId,
            trustHash: arg.trustHash,
            grantedCapabilities: arg.grantedCapabilities,
          },
        }
      );
      return response.pluginInstallation;
    },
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
  const { storeId } = useAdminRequest();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId ? pluginMutationKey(storeId, "toggle") : null;

  const mutation = useSWRMutation<
    PluginInstallationRpc,
    AdminApiError,
    PluginMutationKey | null,
    SetPluginEnabledArgs
  >(
    key,
    async (mutationKey, { arg }) => {
      const action = arg.enabled ? "enable" : "disable";
      const response = await adminMutation<PluginInstallationResponse>(
        mutationKey[1],
        `/plugins/installs/${encodeURIComponent(arg.installationId)}/${action}`,
        { method: "POST" }
      );
      return response.pluginInstallation;
    },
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
  const { storeId } = useAdminRequest();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId ? pluginMutationKey(storeId, "settings") : null;

  const mutation = useSWRMutation<
    PluginInstallationRpc,
    AdminApiError,
    PluginMutationKey | null,
    UpdatePluginSettingsArgs
  >(
    key,
    async (mutationKey, { arg }) => {
      const response = await adminMutation<PluginInstallationResponse>(
        mutationKey[1],
        `/plugins/installs/${encodeURIComponent(arg.installationId)}`,
        { method: "PATCH", body: { settings: arg.settings } }
      );
      return response.pluginInstallation;
    },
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
  const { storeId } = useAdminRequest();
  const revalidateCatalog = useRevalidateCatalog(storeId);
  const key = storeId ? pluginMutationKey(storeId, "uninstall") : null;

  const mutation = useSWRMutation<
    PluginInstallationRpc,
    AdminApiError,
    PluginMutationKey | null,
    string
  >(
    key,
    async (mutationKey, { arg: installationId }) => {
      const response = await adminMutation<PluginInstallationResponse>(
        mutationKey[1],
        `/plugins/installs/${encodeURIComponent(installationId)}`,
        { method: "DELETE" }
      );
      return response.pluginInstallation;
    },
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
  release: PluginReleaseRpc | null | undefined
): PluginManifest | null {
  if (!release) {
    return null;
  }
  try {
    return parsePluginManifest(release.manifest);
  } catch {
    return null;
  }
}

/**
 * Explains why a release cannot be installed. The server enforces the same
 * rules; disabling the button here avoids a pointless round-trip.
 */
export function pluginInstallBlockReason(
  release: PluginReleaseRpc,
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
