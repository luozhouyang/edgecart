import type { DeletedResponse, ListResponse } from "../common/pagination";
import type {
  PriceDTO,
  PriceListDTO,
} from "../dto/pricing";
import type { PriceListStatus, PriceListType } from "../dto/pricing-status";
import type {
  CreatePriceListRequest,
  CreatePriceRequest,
  UpdatePriceListRequest,
  UpdatePriceRequest,
} from "../dto/catalog-requests";
import type { AdminListQuery } from "./common";

export interface PriceListListQuery extends AdminListQuery {
  status?: PriceListStatus;
  type?: PriceListType;
}

export interface AdminPriceListsResource {
  list(
    query?: PriceListListQuery
  ): Promise<ListResponse<"price_lists", PriceListDTO>>;
  create(input: CreatePriceListRequest): Promise<PriceListDTO>;
  get(id: string): Promise<PriceListDTO>;
  update(id: string, input: UpdatePriceListRequest): Promise<PriceListDTO>;
  delete(id: string): Promise<DeletedResponse>;
}

export interface PriceListQuery extends AdminListQuery {
  price_list_id?: string;
  price_set_id?: string;
  currency_code?: string;
}

export interface AdminPricesResource {
  list(query?: PriceListQuery): Promise<ListResponse<"prices", PriceDTO>>;
  createForVariant(
    productId: string,
    variantId: string,
    input: CreatePriceRequest
  ): Promise<PriceDTO>;
  update(id: string, input: UpdatePriceRequest): Promise<PriceDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
