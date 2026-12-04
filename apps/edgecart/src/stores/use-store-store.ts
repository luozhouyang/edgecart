import { create } from "zustand";
import type { Store } from "@/types/store";
import type { StoreRole } from "@edgecart/contract";

interface StoreStore {
  // State
  currentStore: Store | null;
  currentRole: StoreRole | null;
  stores: Store[];
  isLoading: boolean;
  error: string | null;

  // Actions
  setCurrentStore: (store: Store | null) => void;
  setCurrentRole: (role: StoreRole | null) => void;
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

/**
 * The server is the source of truth for the deployment's store; this state is
 * deliberately memory-only so a stale persisted store id cannot outlive a
 * reset, re-deploy, or admin session switch.
 */
export const useStoreStore = create<StoreStore>()((set, get) => ({
  // Initial state
  currentStore: null,
  currentRole: null,
  stores: [],
  isLoading: false,
  error: null,

  // Actions
  setCurrentStore: (store) => {
    set({ currentStore: store, error: null });
  },

  setCurrentRole: (role) => {
    set({ currentRole: role });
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
      currentRole: state.currentStore?.id === storeId ? null : state.currentRole,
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
}));
