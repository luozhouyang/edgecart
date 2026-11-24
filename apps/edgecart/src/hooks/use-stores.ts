import useSWR from 'swr';
import useSWRMutation from 'swr/mutation';
import type { Store, StoreListResponse, CreateStoreRequest, UpdateStoreRequest } from '@/types/store';
import { useStoreStore } from '@/stores/use-store-store';

const fetcher = async <T,>(url: string): Promise<T> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status}`);
  }
  return (await response.json()) as T;
};

const fetcherStore = async (url: string): Promise<Store> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status}`);
  }
  const data = (await response.json()) as { store: Store };
  return data.store;
};

const createStore = async (url: string, { arg }: { arg: CreateStoreRequest }) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(arg),
  });

  if (!response.ok) {
    throw new Error(`Failed to create store: ${response.status}`);
  }

  const data = (await response.json()) as { store: Store };
  return data.store;
};

const updateStore = async (url: string, { arg }: { arg: { id: string; data: UpdateStoreRequest } }) => {
  const response = await fetch(`${url}/${arg.id}`, {
    // Medusa v2 uses POST for updates; keep the same convention.
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(arg.data),
  });

  if (!response.ok) {
    throw new Error(`Failed to update store: ${response.status}`);
  }

  const data = (await response.json()) as { store: Store };
  return data.store;
};

const deleteStore = async (url: string, { arg }: { arg: string }) => {
  const response = await fetch(`${url}/${arg}`, {
    method: 'DELETE',
  });

  if (!response.ok) {
    throw new Error(`Failed to delete store: ${response.status}`);
  }

  return response.json() as Promise<{ id: string; object: string; deleted: boolean }>;
};

export function useStores() {
  const { setStores, setLoading, setError } = useStoreStore();

  const { data, error, isLoading, mutate } = useSWR<StoreListResponse>(
    '/api/stores',
    (url) => fetcher<StoreListResponse>(url),
    {
      onSuccess: (data) => {
        setStores(data.stores);
        setLoading(false);
      },
      onError: (error: Error) => {
        setError(error.message);
        setLoading(false);
      },
      onLoadingSlow: () => {
        setLoading(true);
      },
    }
  );

  return {
    stores: data?.stores || [],
    count: data?.count || 0,
    offset: data?.offset || 0,
    limit: data?.limit || 20,
    isLoading,
    error,
    mutate,
  };
}

export function useStore(storeId: string | null) {
  const { data, error, isLoading } = useSWR<Store>(
    storeId ? `/api/stores/${storeId}` : null,
    fetcherStore
  );

  return {
    store: data,
    isLoading,
    error,
  };
}

export function useCreateStore() {
  const { addStore } = useStoreStore();
  const { mutate: mutateStores } = useStores();

  const { trigger, isMutating, error } = useSWRMutation(
    '/api/stores',
    createStore,
    {
      onSuccess: (newStore) => {
        addStore(newStore);
        mutateStores(); // Refresh the stores list
      },
    }
  );

  return {
    createStore: trigger,
    isCreating: isMutating,
    error,
  };
}

export function useUpdateStore() {
  const { updateStore: updateStoreInState } = useStoreStore();
  const { mutate: mutateStores } = useStores();

  const { trigger, isMutating, error } = useSWRMutation(
    '/api/stores',
    updateStore,
    {
      onSuccess: (updatedStore) => {
        updateStoreInState(updatedStore.id, updatedStore);
        mutateStores(); // Refresh the stores list
      },
    }
  );

  return {
    updateStore: trigger,
    isUpdating: isMutating,
    error,
  };
}

export function useDeleteStore() {
  const { removeStore } = useStoreStore();
  const { mutate: mutateStores } = useStores();

  const { trigger, isMutating, error } = useSWRMutation(
    '/api/stores',
    deleteStore
  );

  const handleDeleteStore = async (storeId: string) => {
    try {
      await trigger(storeId);
      removeStore(storeId);
      mutateStores(); // Refresh the stores list
    } catch (error) {
      console.error('Failed to delete store:', error);
      throw error;
    }
  };

  return {
    deleteStore: handleDeleteStore,
    isDeleting: isMutating,
    error,
  };
}

// Hook for managing current store selection
export function useCurrentStore() {
  const { currentStore, setCurrentStore, getCurrentStoreId, getStoreById } = useStoreStore();

  const switchStore = (storeId: string) => {
    const store = getStoreById(storeId);
    if (store) {
      setCurrentStore(store);
    }
  };

  const clearCurrentStore = () => {
    setCurrentStore(null);
  };

  return {
    currentStore,
    currentStoreId: getCurrentStoreId(),
    switchStore,
    clearCurrentStore,
    setCurrentStore,
  };
}
