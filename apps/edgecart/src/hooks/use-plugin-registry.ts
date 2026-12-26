import { useAdminApi } from "@/hooks/use-admin-api";
import type {
  CreatePluginPublisherRequest,
  PluginPublisherWithKeysDTO,
  PluginRegistryReleaseDTO,
  PluginRegistryReleasePageDTO,
  PluginRegistryReleaseQuery,
  PluginRegistryUsageDTO,
  UpgradePluginInstallRequest,
} from "@edgecart/contract";
import { useMemo } from "react";
import useSWR from "swr";

export type PublisherWithKeys = PluginPublisherWithKeysDTO;
export type RegistryRelease = PluginRegistryReleaseDTO;
export type CreatePublisherInput = CreatePluginPublisherRequest;
export type UpgradeInstallInput = UpgradePluginInstallRequest;
export type ReleaseQueueQuery = PluginRegistryReleaseQuery;

function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export function usePluginRegistryPublishers() {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, mutate } = useSWR<
    PluginPublisherWithKeysDTO[]
  >(
    storeId && api ? ["plugin-registry-publishers", storeId] : null,
    () => api!.pluginRegistry.listPublishers(),
    { revalidateOnFocus: false }
  );
  return {
    publishers: data ?? [],
    error,
    isLoading,
    mutate,
  };
}

export function usePluginRegistryReleases(query: ReleaseQueueQuery) {
  const { storeId, api } = useAdminApi();
  const search = new URLSearchParams();
  search.set("limit", String(query.limit ?? 50));
  search.set("offset", String(query.offset ?? 0));
  if (query.reviewStatus) search.set("reviewStatus", query.reviewStatus);
  if (query.pluginId) search.set("pluginId", query.pluginId);
  const searchString = search.toString();

  const { data, error, isLoading, mutate } = useSWR<
    PluginRegistryReleasePageDTO
  >(
    storeId && api ? ["plugin-registry-releases", storeId, searchString] : null,
    () => api!.pluginRegistry.listReleases(query),
    { revalidateOnFocus: false }
  );

  return {
    releases: data?.releases ?? [],
    count: data?.count ?? 0,
    error,
    isLoading,
    mutate,
  };
}

export function usePluginRegistryUsage(period: string) {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, mutate } = useSWR<PluginRegistryUsageDTO>(
    storeId && api ? ["plugin-registry-usage", storeId, period] : null,
    () => api!.pluginRegistry.getUsage(period),
    { revalidateOnFocus: false }
  );
  return { usage: data?.usage ?? [], error, isLoading, mutate };
}

/**
 * Mutations for the registry page. `api` is null until a store is selected;
 * every action throws a readable error in that state.
 */
export function usePluginRegistryActions() {
  const { api } = useAdminApi();

  return useMemo(() => {
    const requireRegistry = () => {
      if (!api) {
        throw new Error("Select a store first");
      }
      return api.pluginRegistry;
    };

    return {
      createPublisher(input: CreatePublisherInput) {
        return requireRegistry().createPublisher(input);
      },
      createPublisherKey(publisherId: string, name: string) {
        return requireRegistry().createPublisherKey(publisherId, name);
      },
      suspendPublisher(publisherId: string) {
        return requireRegistry().suspendPublisher(publisherId);
      },
      revokePublisherKey(publisherId: string, keyId: string) {
        return requireRegistry().revokePublisherKey(publisherId, keyId);
      },
      approveRelease(releaseId: string, note?: string) {
        return requireRegistry().approveRelease(releaseId, note);
      },
      rejectRelease(releaseId: string, note?: string) {
        return requireRegistry().rejectRelease(releaseId, note);
      },
      upgradeInstall(installId: string, input: UpgradeInstallInput) {
        return requireRegistry().upgradeInstall(installId, input);
      },
    };
  }, [api]);
}

export { currentPeriod };
