import type { StoreDTO, StoreRole } from "@edgecart/contract";

export type Store = StoreDTO;

export type { StoreRole };

/** Response from `POST /api/stores/bootstrap`. */
export interface AdminBootstrapResponse {
  store: StoreDTO;
  role: StoreRole;
  created: boolean;
  isPlatformAdmin: boolean;
}

export interface StoreState {
  currentStore: StoreDTO | null;
  stores: StoreDTO[];
  isLoading: boolean;
  error: string | null;
}
