import type { DeletedResponse, ListResponse } from "../common/pagination";
import type {
  InventoryItemDTO,
  InventoryLevelDTO,
  ReservationItemDTO,
  StockLocationDTO,
} from "../dto/inventory";
import type {
  CreateInventoryItemRequest,
  CreateReservationRequest,
  CreateStockLocationRequest,
  InventoryLevelRequest,
  UpdateInventoryItemRequest,
  UpdateStockLocationRequest,
} from "../dto/catalog-requests";
import type { AdminListQuery } from "./common";

export interface AdminStockLocationsResource {
  list(
    query?: AdminListQuery
  ): Promise<ListResponse<"stock_locations", StockLocationDTO>>;
  create(input: CreateStockLocationRequest): Promise<StockLocationDTO>;
  get(id: string): Promise<StockLocationDTO>;
  update(id: string, input: UpdateStockLocationRequest): Promise<StockLocationDTO>;
  delete(id: string): Promise<DeletedResponse>;
}

export interface AdminInventoryItemsResource {
  list(
    query?: AdminListQuery
  ): Promise<ListResponse<"inventory_items", InventoryItemDTO>>;
  create(input: CreateInventoryItemRequest): Promise<InventoryItemDTO>;
  get(id: string): Promise<InventoryItemDTO>;
  update(id: string, input: UpdateInventoryItemRequest): Promise<InventoryItemDTO>;
  delete(id: string): Promise<DeletedResponse>;
  setLocationLevel(
    id: string,
    input: InventoryLevelRequest
  ): Promise<InventoryLevelDTO>;
}

export interface ReservationListQuery extends AdminListQuery {
  inventory_item_id?: string;
  location_id?: string;
}

export interface AdminReservationsResource {
  list(
    query?: ReservationListQuery
  ): Promise<ListResponse<"reservations", ReservationItemDTO>>;
  create(input: CreateReservationRequest): Promise<ReservationItemDTO>;
  get(id: string): Promise<ReservationItemDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
