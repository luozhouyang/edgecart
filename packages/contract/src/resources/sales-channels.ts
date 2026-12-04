import type { ListResponse } from "../common/pagination";
import type { SalesChannelDTO } from "../dto/sales-channel";
import type { CreateSalesChannelRequest } from "../dto/sales-requests";
import type { AdminListQuery } from "./common";

export interface AdminSalesChannelsResource {
  list(
    query?: AdminListQuery
  ): Promise<ListResponse<"sales_channels", SalesChannelDTO>>;
  create(input: CreateSalesChannelRequest): Promise<SalesChannelDTO>;
}
