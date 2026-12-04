import { useAdminRequest } from "@/hooks/use-admin-request";
import type { ProductListQuery, ProductDTO, ProductListResponse } from "@edgecart/contract";
import useSWR from "swr";

export function useAdminProducts(query: ProductListQuery) {
  const { storeId, api } = useAdminRequest();
  const key = JSON.stringify(query);

  const { data, error, isLoading, mutate } =
    useSWR<ProductListResponse>(
      storeId && api ? ["admin-products", storeId, key] : null,
      () => {
        if (!api) {
          throw new Error("Select a store before loading products");
        }
        return api.products.list(query);
      },
      { revalidateOnFocus: false }
    );

  return { data, error, isLoading, mutate };
}

export function useAdminProduct(productId: string | null) {
  const { storeId, api } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<ProductDTO>(
    storeId && api && productId ? ["admin-product", storeId, productId] : null,
    () => {
      if (!api || !productId) {
        throw new Error("Select a product before loading it");
      }
      return api.products.get(productId);
    },
    { revalidateOnFocus: false }
  );

  return { product: data ?? null, error, isLoading, mutate };
}
