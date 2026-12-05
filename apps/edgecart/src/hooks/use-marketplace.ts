import { useAdminRequest } from "@/hooks/use-admin-request";
import { AdminApiError, adminErrorMessage, type AdminRequestOptions } from "@/lib/admin/api";
import type {
  MarketplaceConnectPollDTO,
  MarketplaceConnectStartDTO,
  MarketplaceConnectionDTO,
  MarketplaceUpdateDTO,
  PluginInstallationDTO,
} from "@edgecart/contract";
import type {
  MarketplaceCatalogItem,
  MarketplaceReleasePreflight,
} from "@edgecart/marketplace-contract";
import { useCallback, useEffect, useState } from "react";

const DEFAULT_SCOPES = [
  "catalog:read",
  "artifact:read",
  "updates:read",
  "revocations:read",
  "telemetry:write",
];

function asAdminApiError(error: unknown): AdminApiError {
  if (error instanceof AdminApiError) return error;
  return new AdminApiError(0, {
    type: "network_error",
    message:
      error instanceof Error ? error.message : "The request could not be completed.",
  });
}

export function useMarketplace() {
  const { storeId, request } = useAdminRequest();
  const [connection, setConnection] = useState<MarketplaceConnectionDTO | null>(
    null
  );
  const [attempt, setAttempt] = useState<MarketplaceConnectStartDTO | null>(
    null
  );
  const [catalog, setCatalog] = useState<MarketplaceCatalogItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [updates, setUpdates] = useState<MarketplaceUpdateDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async <T,>(path: string, init?: AdminRequestOptions<object>): Promise<T> => {
      if (!request) throw new Error("Select a store first");
      try {
        return await request<T>(path, init);
      } catch (requestError) {
        throw asAdminApiError(requestError);
      }
    },
    [request]
  );

  const loadConnection = useCallback(async () => {
    if (!storeId || !request) {
      setConnection(null);
      return null;
    }
    try {
      const result = await call<{
        marketplaceConnection: MarketplaceConnectionDTO | null;
      }>("/marketplace/connection");
      setConnection(result.marketplaceConnection);
      return result.marketplaceConnection;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    }
  }, [storeId, request, call]);

  const loadCatalog = useCallback(
    async (query = "") => {
      if (!storeId || !request) {
        setCatalog([]);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const suffix = query.trim()
          ? `?q=${encodeURIComponent(query.trim())}&limit=30`
          : "?limit=30";
        const page = await call<{
          items: MarketplaceCatalogItem[];
          next_cursor: string | null;
        }>(`/marketplace/catalog${suffix}`);
        setCatalog(page.items);
        setNextCursor(page.next_cursor);
      } catch (requestError) {
        setError(adminErrorMessage(asAdminApiError(requestError)));
      } finally {
        setLoading(false);
      }
    },
    [storeId, request, call]
  );

  const loadUpdates = useCallback(async () => {
    if (!storeId || !request) {
      setUpdates([]);
      return;
    }
    try {
      const result = await call<{ marketplaceUpdates: MarketplaceUpdateDTO[] }>(
        "/marketplace/updates"
      );
      setUpdates(result.marketplaceUpdates);
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
    }
  }, [storeId, request, call]);

  const refresh = useCallback(async () => {
    const active = await loadConnection();
    if (active?.status === "active") {
      await Promise.all([loadCatalog(), loadUpdates()]);
      return;
    }
    setCatalog([]);
    setUpdates([]);
  }, [loadConnection, loadCatalog, loadUpdates]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const startConnect = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await call<{
        marketplaceConnectAttempt: MarketplaceConnectStartDTO;
      }>("/marketplace/connect/start", {
        method: "POST",
        body: { scopes: DEFAULT_SCOPES },
      });
      setAttempt(result.marketplaceConnectAttempt);
      return result.marketplaceConnectAttempt;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    } finally {
      setBusy(false);
    }
  }, [call]);

  const pollConnect = useCallback(async () => {
    if (!attempt) return null;
    try {
      const result = await call<{ marketplaceConnect: MarketplaceConnectPollDTO }>(
        "/marketplace/connect/poll",
        { method: "POST", body: {} }
      );
      if (result.marketplaceConnect.status === "pending") {
        setAttempt((previous) =>
          previous
            ? {
                ...previous,
                intervalSeconds: result.marketplaceConnect.intervalSeconds,
              }
            : previous
        );
      }
      if (result.marketplaceConnect.status === "connected") {
        setAttempt(null);
        setConnection(result.marketplaceConnect.connection);
        await Promise.all([loadCatalog(), loadUpdates()]);
      }
      if (
        result.marketplaceConnect.status === "denied" ||
        result.marketplaceConnect.status === "expired" ||
        result.marketplaceConnect.status === "cancelled"
      ) {
        setAttempt(null);
        setError(
          result.marketplaceConnect.status === "denied"
            ? "The marketplace connection was denied."
            : "The marketplace connection attempt expired."
        );
      }
      return result.marketplaceConnect;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    }
  }, [attempt, call, loadCatalog, loadUpdates]);

  useEffect(() => {
    if (!attempt) return;
    const interval = Math.max(attempt.intervalSeconds, 5) * 1000;
    const timer = window.setInterval(() => {
      void pollConnect();
    }, interval);
    return () => window.clearInterval(timer);
  }, [attempt, pollConnect]);

  const cancelConnect = useCallback(async () => {
    await call("/marketplace/connect/cancel", { method: "POST", body: {} });
    setAttempt(null);
  }, [call]);

  const disconnect = useCallback(async () => {
    setBusy(true);
    try {
      await call("/marketplace/disconnect", { method: "POST", body: {} });
      setConnection(null);
      setCatalog([]);
      setUpdates([]);
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
    } finally {
      setBusy(false);
    }
  }, [call]);

  const reset = useCallback(
    async (confirm: string) => {
      setBusy(true);
      setError(null);
      try {
        await call("/marketplace/reset", {
          method: "POST",
          body: { confirm },
        });
        setConnection(null);
        setAttempt(null);
        setCatalog([]);
        setUpdates([]);
        await loadConnection();
        return true;
      } catch (requestError) {
        setError(adminErrorMessage(asAdminApiError(requestError)));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [call, loadConnection]
  );

  const updateSettings = useCallback(
    async (input: { telemetryEnabled?: boolean; syncIntervalMinutes?: number }) => {
      const result = await call<{
        marketplaceConnection: MarketplaceConnectionDTO;
      }>("/marketplace/connection", {
        method: "PATCH",
        body: input,
      });
      setConnection(result.marketplaceConnection);
      return result.marketplaceConnection;
    },
    [call]
  );

  const preflight = useCallback(
    async (remoteReleaseId: string) => {
      const result = await call<{
        marketplaceRelease: MarketplaceReleasePreflight;
      }>(`/marketplace/releases/${encodeURIComponent(remoteReleaseId)}`);
      return result.marketplaceRelease;
    },
    [call]
  );

  const install = useCallback(
    async (input: {
      marketplaceReleaseId: string;
      trustHash: string;
      grantedCapabilities: string[];
    }) => {
      setBusy(true);
      setError(null);
      try {
        const result = await call<{
          pluginReleaseId: string;
          pluginInstallation: PluginInstallationDTO;
        }>("/marketplace/installs", {
          method: "POST",
          body: input,
        });
        await Promise.all([loadCatalog(), loadUpdates()]);
        return result;
      } catch (requestError) {
        setError(adminErrorMessage(asAdminApiError(requestError)));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [call, loadCatalog, loadUpdates]
  );

  const checkUpdates = useCallback(async () => {
    setBusy(true);
    try {
      const result = await call<{ marketplaceUpdates: MarketplaceUpdateDTO[] }>(
        "/marketplace/updates/check",
        { method: "POST", body: {} }
      );
      setUpdates(result.marketplaceUpdates);
      return result.marketplaceUpdates;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    } finally {
      setBusy(false);
    }
  }, [call]);

  const applyUpdate = useCallback(
    async (input: {
      pluginId: string;
      trustHash: string;
      grantedCapabilities: string[];
    }) => {
      setBusy(true);
      try {
        await call(
          `/marketplace/updates/${encodeURIComponent(input.pluginId)}/apply`,
          {
            method: "POST",
            body: {
              trustHash: input.trustHash,
              grantedCapabilities: input.grantedCapabilities,
            },
          }
        );
        await loadUpdates();
        return true;
      } catch (requestError) {
        setError(adminErrorMessage(asAdminApiError(requestError)));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [call, loadUpdates]
  );

  const dismissUpdate = useCallback(
    async (pluginId: string) => {
      await call(`/marketplace/updates/${encodeURIComponent(pluginId)}/dismiss`, {
        method: "POST",
        body: {},
      });
      await loadUpdates();
    },
    [call, loadUpdates]
  );

  return {
    connection,
    attempt,
    catalog,
    nextCursor,
    updates,
    loading,
    busy,
    error,
    setError,
    startConnect,
    pollConnect,
    cancelConnect,
    disconnect,
    reset,
    updateSettings,
    preflight,
    install,
    checkUpdates,
    applyUpdate,
    dismissUpdate,
    refresh,
    search: loadCatalog,
  };
}
