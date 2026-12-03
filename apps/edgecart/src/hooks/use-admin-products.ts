import { useAdminRequest } from "@/hooks/use-admin-orders";
import type { ProductDTO } from "@edgecart/commerce";
import useSWR from "swr";

export interface AdminProductListResponse {
  products: ProductDTO[];
  count: number;
  offset: number;
  limit: number;
}

export interface AdminProductResponse {
  product: ProductDTO;
}

export function useAdminProducts(query: {
  q?: string;
  status?: string;
  limit?: number;
  offset?: number;
}) {
  const { storeId, request } = useAdminRequest();
  const search = new URLSearchParams();
  search.set("limit", String(query.limit ?? 20));
  search.set("offset", String(query.offset ?? 0));
  if (query.q) search.set("q", query.q);
  if (query.status) search.set("status", query.status);
  const key = search.toString();

  const { data, error, isLoading, mutate } =
    useSWR<AdminProductListResponse>(
      storeId ? ["admin-products", storeId, key] : null,
      () => request!<AdminProductListResponse>(`/products?${key}`),
      { revalidateOnFocus: false }
    );

  return { data, error, isLoading, mutate };
}

export function useAdminProduct(productId: string | null) {
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<AdminProductResponse>(
    storeId && productId ? ["admin-product", storeId, productId] : null,
    () => request!<AdminProductResponse>(`/products/${productId}`),
    { revalidateOnFocus: false }
  );
  return { product: data?.product ?? null, error, isLoading, mutate };
}
