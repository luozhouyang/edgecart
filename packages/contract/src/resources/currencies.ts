import type { ListResponse } from "../common/pagination";
import type { CurrencyDTO } from "../dto/currency";
import type { AdminListQuery } from "./common";

export interface AdminCurrenciesResource {
  list(query?: AdminListQuery): Promise<ListResponse<"currencies", CurrencyDTO>>;
}
