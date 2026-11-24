import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { Store } from '@/types/store';

interface StoreStore {
  // State
  currentStore: Store | null;
  stores: Store[];
  isLoading: boolean;
  error: string | null;

  // Actions
  setCurrentStore: (store: Store | null) => void;
  setStores: (stores: Store[]) => void;
  addStore: (store: Store) => void;
  updateStore: (storeId: string, updates: Partial<Store>) => void;
  removeStore: (storeId: string) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  clearError: () => void;
  
  // Computed
  getCurrentStoreId: () => string | null;
  getStoreById: (id: string) => Store | undefined;
}

export const useStoreStore = create<StoreStore>()(
  persist(
    (set, get) => ({
      // Initial state
      currentStore: null,
      stores: [],
      isLoading: false,
      error: null,

      // Actions
      setCurrentStore: (store) => {
        set({ currentStore: store, error: null });
      },

      setStores: (stores) => {
        set({ stores, error: null });
      },

      addStore: (store) => {
        set((state) => ({
          stores: [...state.stores, store],
          error: null,
        }));
      },

      updateStore: (storeId, updates) => {
        set((state) => ({
          stores: state.stores.map((store) =>
            store.id === storeId ? { ...store, ...updates } : store
          ),
          currentStore:
            state.currentStore?.id === storeId
              ? { ...state.currentStore, ...updates }
              : state.currentStore,
          error: null,
        }));
      },

      removeStore: (storeId) => {
        set((state) => ({
          stores: state.stores.filter((store) => store.id !== storeId),
          currentStore:
            state.currentStore?.id === storeId ? null : state.currentStore,
          error: null,
        }));
      },

      setLoading: (loading) => {
        set({ isLoading: loading });
      },

      setError: (error) => {
        set({ error, isLoading: false });
      },

      clearError: () => {
        set({ error: null });
      },

      // Computed getters
      getCurrentStoreId: () => {
        return get().currentStore?.id || null;
      },

      getStoreById: (id) => {
        return get().stores.find((store) => store.id === id);
      },
    }),
    {
      name: 'edgecart-store-storage',
      storage: createJSONStorage(() => localStorage),
      // Only persist essential data
      partialize: (state) => ({
        currentStore: state.currentStore,
        stores: state.stores,
      }),
    }
  )
);