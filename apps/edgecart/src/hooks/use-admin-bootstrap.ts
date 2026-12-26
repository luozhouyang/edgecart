import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useStoreStore } from "@/stores/use-store-store";
import type { AdminBootstrapResponse } from "@/types/store";

interface ApiErrorBody {
  type?: string;
  message?: string;
  code?: string;
}

export class AdminBootstrapError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.message || `Request failed with status ${status}`);
    this.name = "AdminBootstrapError";
    this.status = status;
    this.code = body?.code;
  }
}

async function fetchAdminBootstrap(): Promise<AdminBootstrapResponse> {
  const response = await fetch("/api/stores/bootstrap", {
    method: "POST",
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await response.json()) as ApiErrorBody;
    } catch {
      body = null;
    }
    throw new AdminBootstrapError(response.status, body);
  }

  return (await response.json()) as AdminBootstrapResponse;
}

/**
 * Loads the deployment store before the admin shell renders. The first
 * signed-in admin gets one created; later admins reuse it.
 *
 * `ready` flips only after the store and role have been written to the
 * zustand store, so every child can read `useCurrentStore()` synchronously.
 */
export function useAdminBootstrap() {
  const setStores = useStoreStore((state) => state.setStores);
  const setCurrentStore = useStoreStore((state) => state.setCurrentStore);
  const setCurrentRole = useStoreStore((state) => state.setCurrentRole);
  const [ready, setReady] = useState(false);

  const {
    data,
    error,
    isLoading,
    refetch: retry,
  } = useQuery<AdminBootstrapResponse, Error>({
    queryKey: ["admin-bootstrap"],
    queryFn: fetchAdminBootstrap,
  });

  useEffect(() => {
    if (!data) {
      return;
    }
    setStores([data.store]);
    setCurrentStore(data.store);
    setCurrentRole(data.role);
    setReady(true);
  }, [data, setStores, setCurrentStore, setCurrentRole]);

  return {
    store: data?.store ?? null,
    role: data?.role ?? null,
    isPlatformAdmin: data?.isPlatformAdmin ?? false,
    isLoading,
    ready,
    error,
    retry,
  };
}
