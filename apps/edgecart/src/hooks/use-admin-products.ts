import { useAdminApi } from "@/hooks/use-admin-api";
import { useQuery } from "@tanstack/react-query";
import type {
  ProductListQuery,
  ProductDTO,
  ProductListResponse,
} from "@edgecart/contract";

export function useAdminProducts(query: ProductListQuery) {
  const { storeId, api } = useAdminApi();
  const key = JSON.stringify(query);

  const { data, error, isLoading, refetch: mutate } =
    useQuery<ProductListResponse>({
      queryKey: ["admin-products", storeId ?? "none", key],
      queryFn: () => api!.products.list(query),
      enabled: Boolean(storeId && api),
    });

  return { data, error, isLoading, mutate };
}

export function useAdminProduct(productId: string | null) {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } = useQuery<ProductDTO>({
    queryKey: ["admin-product", storeId ?? "none", productId],
    queryFn: () => api!.products.get(productId!),
    enabled: Boolean(storeId && api && productId),
  });

  return { product: data ?? null, error, isLoading, mutate };
}
