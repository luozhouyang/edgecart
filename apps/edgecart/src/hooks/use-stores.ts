import useSWRMutation from "swr/mutation";

import { useStoreStore } from "@/stores/use-store-store";
import type { Store } from "@/types/store";
import type { UpdateStoreRequest } from "@edgecart/contract";

interface UpdateStoreArg {
  id: string;
  data: UpdateStoreRequest;
}

async function updateStore(
  url: string,
  { arg }: { arg: UpdateStoreArg }
): Promise<Store> {
  const response = await fetch(`${url}/${arg.id}`, {
    // Medusa v2 uses POST for updates; keep the same convention.
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(arg.data),
  });

  if (!response.ok) {
    let body: { message?: string } | null = null;
    try {
      body = (await response.json()) as { message?: string };
    } catch {
      body = null;
    }
    throw new Error(
      body?.message || `Failed to update store: ${response.status}`
    );
  }

  const data = (await response.json()) as { store: Store };
  return data.store;
}

export function useUpdateStore() {
  const updateStoreInState = useStoreStore((state) => state.updateStore);

  const { trigger, isMutating, error } = useSWRMutation(
    "/api/stores",
    updateStore,
    {
      onSuccess: (updatedStore) => {
        updateStoreInState(updatedStore.id, updatedStore);
      },
    }
  );

  return {
    updateStore: trigger,
    isUpdating: isMutating,
    error,
  };
}

/**
 * The deployment's store. Single-store UX means there is nothing to switch;
 * admin bootstrap sets this once before the admin shell renders.
 */
export function useCurrentStore() {
  const currentStore = useStoreStore((state) => state.currentStore);
  const currentRole = useStoreStore((state) => state.currentRole);

  return {
    currentStore,
    currentStoreId: currentStore?.id ?? null,
    currentRole,
  };
}
