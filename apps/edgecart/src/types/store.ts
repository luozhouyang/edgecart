import type {
  StoreDTO,
  StoreListResponse,
  StoreRole,
} from "@edgecart/contract";

export type Store = StoreDTO;

export type { StoreListResponse, StoreRole };

/** Response from `POST /api/stores/bootstrap`. */
export interface AdminBootstrapResponse {
  store: StoreDTO;
  role: StoreRole;
  created: boolean;
}

/** @deprecated use StoreListResponse */
export type StoreApiResponse = StoreListResponse;

export interface StoreState {
  currentStore: StoreDTO | null;
  stores: StoreDTO[];
  isLoading: boolean;
  error: string | null;
}
