import { useCurrentStore } from "@/hooks/use-stores";
import { createAdminApi } from "@/lib/admin/api";
import { useMemo } from "react";

export function useAdminApi() {
  const { currentStoreId } = useCurrentStore();
  const api = useMemo(
    () => (currentStoreId ? createAdminApi({ storeId: currentStoreId }) : null),
    [currentStoreId]
  );
  return { storeId: currentStoreId, api };
}
