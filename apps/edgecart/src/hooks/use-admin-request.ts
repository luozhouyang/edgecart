import { useCurrentStore } from "@/hooks/use-stores";
import { createAdminApi, createAdminRequest } from "@/lib/admin/api";
import { useMemo } from "react";

export function useAdminRequest() {
  const { currentStoreId } = useCurrentStore();
  const request = useMemo(
    () => (currentStoreId ? createAdminRequest(currentStoreId) : null),
    [currentStoreId]
  );
  const api = useMemo(
    () => (currentStoreId ? createAdminApi({ storeId: currentStoreId }) : null),
    [currentStoreId]
  );
  return { storeId: currentStoreId, request, api };
}
