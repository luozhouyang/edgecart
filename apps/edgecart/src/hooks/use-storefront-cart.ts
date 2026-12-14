import { useStorefront } from "@/components/storefront/storefront-provider";
import {
  StorefrontApiError,
  type CartDTO,
  type StorefrontApi,
  type UpdateCartRequest,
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
  api: StorefrontApi
): Promise<LoadedCart> {
  const cartId = getStoredCartId(storeHandle);
  if (!cartId) {
    return { cart: null, cartId: null };
  }

  try {
    const cart = await api.carts.get(cartId);
    return { cart, cartId };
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
  const { config, api } = useStorefront();
  const { mutate: globalMutate } = useSWRConfig();
  const storeHandle = config.store.handle;
  const key = storefrontCartKey(storeHandle);

  const { data, error, isLoading, mutate } = useSWR<LoadedCart>(
    key,
    () => loadStoredCart(storeHandle, api),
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
        const cart = await api.carts.create({
          regionId: config.defaultRegion?.id,
          currencyCode: config.defaultRegion?.currencyCode,
        });
        cartId = cart.id;
        storeCartId(storeHandle, cartId);
      }

      const cart = await run(cartId);
      await mutate({ cart, cartId }, { revalidate: false });
      return cart;
    },
    [api, config.defaultRegion, data?.cartId, mutate, storeHandle]
  );

  const addItem = useCallback(
    async (variantId: string, quantity = 1) => {
      return mutateCart(
        async (cartId) =>
          await api.carts.lineItems.add(cartId, {
            variantId: variantId,
            quantity,
          }),
        { createIfMissing: true }
      );
    },
    [api, mutateCart]
  );

  const updateItem = useCallback(
    async (lineId: string, quantity: number) => {
      return mutateCart(
        async (cartId) =>
          await api.carts.lineItems.update(cartId, lineId, { quantity })
      );
    },
    [api, mutateCart]
  );

  const removeItem = useCallback(
    async (lineId: string) => {
      return mutateCart(async (cartId) => {
        await api.carts.lineItems.remove(cartId, lineId);
        return await api.carts.get(cartId);
      });
    },
    [api, mutateCart]
  );

  const updateCart = useCallback(
    async (body: UpdateCartRequest) => {
      return mutateCart(
        async (cartId) => await api.carts.update(cartId, body)
      );
    },
    [api, mutateCart]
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
          await api.carts.shippingMethods.remove(cartId, methodId);
        }
        return await api.carts.shippingMethods.add(cartId, {
          shippingOptionId: shippingOptionId,
        });
      });
    },
    [api, mutateCart]
  );

  const applyPromotion = useCallback(
    async (code: string) => {
      return mutateCart(
        async (cartId) => await api.carts.promotions.apply(cartId, { code })
      );
    },
    [api, mutateCart]
  );

  const removePromotion = useCallback(
    async (promotionId: string) => {
      return mutateCart(
        async (cartId) =>
          await api.carts.promotions.remove(cartId, promotionId)
      );
    },
    [api, mutateCart]
  );

  const applyGiftCard = useCallback(
    async (code: string, amount?: number) => {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : undefined;
      return mutateCart(
        async (cartId) =>
          await api.carts.giftCards.apply(cartId, {
            code,
            amount,
            idempotencyKey,
          })
      );
    },
    [api, mutateCart]
  );

  const removeGiftCard = useCallback(
    async (giftCardId: string) => {
      return mutateCart(
        async (cartId) =>
          await api.carts.giftCards.remove(cartId, giftCardId)
      );
    },
    [api, mutateCart]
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
    applyGiftCard,
    removeGiftCard,
  };
}
