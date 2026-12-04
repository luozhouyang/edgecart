import type { DeletedResponse, ListResponse } from "../common/pagination";
import type { ProductCategoryDTO } from "../dto/product";
import type {
  CreateCategoryRequest,
  UpdateCategoryRequest,
} from "../dto/catalog-requests";
import type { AdminListQuery } from "./common";

export interface CategoryListQuery extends AdminListQuery {
  parent_category_id?: string;
  is_active?: boolean;
  is_internal?: boolean;
}

export interface AdminCategoriesResource {
  list(
    query?: CategoryListQuery
  ): Promise<ListResponse<"categories", ProductCategoryDTO>>;
  create(input: CreateCategoryRequest): Promise<ProductCategoryDTO>;
  get(id: string): Promise<ProductCategoryDTO>;
  update(id: string, input: UpdateCategoryRequest): Promise<ProductCategoryDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
