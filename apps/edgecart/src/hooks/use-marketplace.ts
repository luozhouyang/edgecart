import { useAdminApi } from "@/hooks/use-admin-api";
import { AdminApiError, adminErrorMessage } from "@/lib/admin/api";
import type {
  MarketplaceConnectStartDTO,
  MarketplaceConnectionDTO,
  MarketplaceUpdateDTO,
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
  const { storeId, api } = useAdminApi();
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

  const requireMarketplace = useCallback(() => {
    if (!api) {
      throw new Error("Select a store first");
    }
    return api.marketplace;
  }, [api]);

  const loadConnection = useCallback(async () => {
    if (!storeId || !api) {
      setConnection(null);
      return null;
    }
    try {
      const active = await api.marketplace.getConnection();
      setConnection(active);
      return active;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    }
  }, [storeId, api]);

  const loadCatalog = useCallback(
    async (query = "") => {
      if (!storeId || !api) {
        setCatalog([]);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const trimmed = query.trim();
        const page = await api.marketplace.catalog<MarketplaceCatalogItem>({
          ...(trimmed ? { q: trimmed } : {}),
          limit: 30,
        });
        setCatalog(page.items);
        setNextCursor(page.next_cursor);
      } catch (requestError) {
        setError(adminErrorMessage(asAdminApiError(requestError)));
      } finally {
        setLoading(false);
      }
    },
    [storeId, api]
  );

  const loadUpdates = useCallback(async () => {
    if (!storeId || !api) {
      setUpdates([]);
      return;
    }
    try {
      const rows = await api.marketplace.listUpdates();
      setUpdates(rows);
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
    }
  }, [storeId, api]);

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
      const next = await requireMarketplace().startConnect({
        scopes: DEFAULT_SCOPES,
      });
      setAttempt(next);
      return next;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    } finally {
      setBusy(false);
    }
  }, [requireMarketplace]);

  const pollConnect = useCallback(async () => {
    if (!attempt) return null;
    try {
      const result = await requireMarketplace().pollConnect();
      if (result.status === "pending") {
        setAttempt((previous) =>
          previous
            ? {
                ...previous,
                intervalSeconds: result.intervalSeconds,
              }
            : previous
        );
      }
      if (result.status === "connected") {
        setAttempt(null);
        setConnection(result.connection);
        await Promise.all([loadCatalog(), loadUpdates()]);
      }
      if (
        result.status === "denied" ||
        result.status === "expired" ||
        result.status === "cancelled"
      ) {
        setAttempt(null);
        setError(
          result.status === "denied"
            ? "The marketplace connection was denied."
            : "The marketplace connection attempt expired."
        );
      }
      return result;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    }
  }, [attempt, requireMarketplace, loadCatalog, loadUpdates]);

  useEffect(() => {
    if (!attempt) return;
    const interval = Math.max(attempt.intervalSeconds, 5) * 1000;
    const timer = window.setInterval(() => {
      void pollConnect();
    }, interval);
    return () => window.clearInterval(timer);
  }, [attempt, pollConnect]);

  const cancelConnect = useCallback(async () => {
    await requireMarketplace().cancelConnect();
    setAttempt(null);
  }, [requireMarketplace]);

  const disconnect = useCallback(async () => {
    setBusy(true);
    try {
      await requireMarketplace().disconnect();
      setConnection(null);
      setCatalog([]);
      setUpdates([]);
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
    } finally {
      setBusy(false);
    }
  }, [requireMarketplace]);

  const updateSettings = useCallback(
    async (input: { telemetryEnabled?: boolean; syncIntervalMinutes?: number }) => {
      const updated = await requireMarketplace().updateConnection(input);
      setConnection(updated);
      return updated;
    },
    [requireMarketplace]
  );

  const preflight = useCallback(
    async (remoteReleaseId: string) => {
      return await requireMarketplace().preflight<MarketplaceReleasePreflight>(
        remoteReleaseId
      );
    },
    [requireMarketplace]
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
        const result = await requireMarketplace().install(input);
        await Promise.all([loadCatalog(), loadUpdates()]);
        return result;
      } catch (requestError) {
        setError(adminErrorMessage(asAdminApiError(requestError)));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [requireMarketplace, loadCatalog, loadUpdates]
  );

  const checkUpdates = useCallback(async () => {
    setBusy(true);
    try {
      const rows = await requireMarketplace().checkUpdates();
      setUpdates(rows);
      return rows;
    } catch (requestError) {
      setError(adminErrorMessage(asAdminApiError(requestError)));
      return null;
    } finally {
      setBusy(false);
    }
  }, [requireMarketplace]);

  const applyUpdate = useCallback(
    async (input: {
      pluginId: string;
      trustHash: string;
      grantedCapabilities: string[];
    }) => {
      setBusy(true);
      try {
        await requireMarketplace().applyUpdate(input.pluginId, {
          trustHash: input.trustHash,
          grantedCapabilities: input.grantedCapabilities,
        });
        await loadUpdates();
        return true;
      } catch (requestError) {
        setError(adminErrorMessage(asAdminApiError(requestError)));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [requireMarketplace, loadUpdates]
  );

  const dismissUpdate = useCallback(
    async (pluginId: string) => {
      await requireMarketplace().dismissUpdate(pluginId);
      await loadUpdates();
    },
    [requireMarketplace, loadUpdates]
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
