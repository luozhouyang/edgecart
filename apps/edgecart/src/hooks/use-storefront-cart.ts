import { useStorefront } from "@/components/storefront/storefront-provider";
import type { CartDTO, UpdateCartRequest } from "@edgecart/commerce";
import {
  StorefrontApiError,
  type StorefrontCartResponse,
  type StorefrontRequest,
} from "@/lib/storefront/api";
import {
  clearStoredCartId,
  getStoredCartId,
  storeCartId,
} from "@/lib/storefront/session";
import { useCallback, useEffect, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

const cartKeyPrefix = "storefront-cart";

export function storefrontCartKey(storeHandle: string): string {
  return `${cartKeyPrefix}:${storeHandle}`;
}

interface LoadedCart {
  cart: CartDTO | null;
  cartId: string | null;
}

async function loadStoredCart(
  storeHandle: string,
  request: StorefrontRequest
): Promise<LoadedCart> {
  const cartId = getStoredCartId(storeHandle);
  if (!cartId) {
    return { cart: null, cartId: null };
  }

  try {
    const response = await request<StorefrontCartResponse>(
      `/store/carts/${cartId}`
    );
    return { cart: response.cart, cartId };
  } catch (error) {
    // A stale id (cart deleted, different deployment data) must not wedge the
    // storefront; forget it and start fresh on the next add-to-cart.
    if (error instanceof StorefrontApiError && error.status === 404) {
      clearStoredCartId(storeHandle);
      return { cart: null, cartId: null };
    }
    throw error;
  }
}

/**
 * The storefront cart lives in sessionStorage and is reconciled against the
 * API on load. Mutations return the updated cart, so no extra refetch is
 * needed after a successful write.
 */
export function useStorefrontCart() {
  const { config, request } = useStorefront();
  const { mutate: globalMutate } = useSWRConfig();
  const storeHandle = config.store.handle;
  const key = storefrontCartKey(storeHandle);

  const { data, error, isLoading, mutate } = useSWR<LoadedCart>(
    key,
    () => loadStoredCart(storeHandle, request),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  // `data` is undefined until the first fetch resolves; treat a missing
  // sessionStorage id as "no cart yet" without a loading flash.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);

  const mutateCart = useCallback(
    async (
      run: (cartId: string) => Promise<CartDTO>,
      options: { createIfMissing?: boolean } = {}
    ): Promise<CartDTO> => {
      let cartId = data?.cartId ?? getStoredCartId(storeHandle);

      if (!cartId) {
        if (!options.createIfMissing) {
          throw new Error("Cart is empty");
        }
        const response = await request<StorefrontCartResponse>("/store/carts", {
          body: {
            region_id: config.default_region?.id,
            currency_code: config.default_region?.currency_code,
          },
        });
        cartId = response.cart.id;
        storeCartId(storeHandle, cartId);
      }

      const cart = await run(cartId);
      await mutate({ cart, cartId }, { revalidate: false });
      return cart;
    },
    [config.default_region, data?.cartId, mutate, request, storeHandle]
  );

  const addItem = useCallback(
    async (variantId: string, quantity = 1) => {
      return mutateCart(
        async (cartId) => {
          const response = await request<StorefrontCartResponse>(
            `/store/carts/${cartId}/line-items`,
            { body: { variant_id: variantId, quantity } }
          );
          return response.cart;
        },
        { createIfMissing: true }
      );
    },
    [mutateCart, request]
  );

  const updateItem = useCallback(
    async (lineId: string, quantity: number) => {
      return mutateCart(async (cartId) => {
        const response = await request<StorefrontCartResponse>(
          `/store/carts/${cartId}/line-items/${lineId}`,
          { body: { quantity } }
        );
        return response.cart;
      });
    },
    [mutateCart, request]
  );

  const removeItem = useCallback(
    async (lineId: string) => {
      return mutateCart(async (cartId) => {
        await request(`/store/carts/${cartId}/line-items/${lineId}`, {
          method: "DELETE",
        });
        const response = await request<StorefrontCartResponse>(
          `/store/carts/${cartId}`
        );
        return response.cart;
      });
    },
    [mutateCart, request]
  );

  const updateCart = useCallback(
    async (body: UpdateCartRequest) => {
      return mutateCart(async (cartId) => {
        const response = await request<StorefrontCartResponse>(
          `/store/carts/${cartId}`,
          { body }
        );
        return response.cart;
      });
    },
    [mutateCart, request]
  );

  /**
   * The cart API appends shipping methods (a cart may be split across
   * fulfillments), so choosing a method at checkout must first clear the
   * previously selected ones or a repeated submit would charge shipping
   * twice.
   */
  const selectShippingOption = useCallback(
    async (shippingOptionId: string, existingMethodIds: string[]) => {
      return mutateCart(async (cartId) => {
        for (const methodId of existingMethodIds) {
          await request(
            `/store/carts/${cartId}/shipping-methods/${methodId}`,
            { method: "DELETE" }
          );
        }
        const response = await request<StorefrontCartResponse>(
          `/store/carts/${cartId}/shipping-methods`,
          { body: { shipping_option_id: shippingOptionId } }
        );
        return response.cart;
      });
    },
    [mutateCart, request]
  );

  const applyPromotion = useCallback(
    async (code: string) => {
      return mutateCart(async (cartId) => {
        const response = await request<StorefrontCartResponse>(
          `/store/carts/${cartId}/promotions`,
          { body: { code } }
        );
        return response.cart;
      });
    },
    [mutateCart, request]
  );

  const removePromotion = useCallback(
    async (promotionId: string) => {
      return mutateCart(async (cartId) => {
        const response = await request<StorefrontCartResponse>(
          `/store/carts/${cartId}/promotions/${promotionId}`,
          { method: "DELETE" }
        );
        return response.cart;
      });
    },
    [mutateCart, request]
  );

  const refresh = useCallback(async () => {
    await globalMutate(key);
  }, [globalMutate, key]);

  return {
    cart: data?.cart ?? null,
    cartId: data?.cartId ?? null,
    isLoading: !hydrated || isLoading,
    error,
    mutate,
    refresh,
    addItem,
    updateItem,
    removeItem,
    updateCart,
    selectShippingOption,
    applyPromotion,
    removePromotion,
  };
}
