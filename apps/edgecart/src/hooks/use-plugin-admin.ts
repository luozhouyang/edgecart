import { useAdminApi } from "@/hooks/use-admin-api";
import { AdminApiError } from "@/lib/admin/api";
import type {
  AdminBlockResponse,
  AdminFormValues,
  AdminQuery,
} from "@edgecart/plugin-blocks";
import type { PluginHookResultValue } from "@edgecart/plugin-sdk";
import { useMutation, useQuery } from "@tanstack/react-query";

type PluginAdminQueryKey = readonly [
  "admin-plugin-page",
  string,
  string,
  string,
  string,
];

function pageKey(
  storeId: string,
  installId: string,
  page: string,
  query: AdminQuery | undefined
): PluginAdminQueryKey {
  return [
    "admin-plugin-page",
    storeId,
    installId,
    page,
    JSON.stringify(query ?? {}),
  ] as const;
}

/**
 * Loads one host-rendered plugin console page. The request is a POST because
 * the query can contain filters, but it is read-only on the plugin side.
 */
export function usePluginAdminPage(
  installId: string | null,
  page: string,
  query: AdminQuery | undefined,
  enabled = true
) {
  const { storeId, api } = useAdminApi();
  const queryKey = pageKey(
    storeId ?? "none",
    installId ?? "none",
    page,
    query
  );

  const { data, error, isLoading, refetch: mutate } = useQuery<
    AdminBlockResponse,
    AdminApiError
  >({
    queryKey,
    queryFn: () =>
      api!.plugins.admin.page<AdminBlockResponse>(installId!, page, query),
    enabled: Boolean(storeId && api && installId && enabled),
  });

  return {
    consolePage: data ?? null,
    error,
    isLoading,
    mutate,
  };
}

export type PluginAdminActionArgs =
  | {
      type: "block_action";
      action_id: string;
      block_id?: string;
      value?: PluginHookResultValue;
    }
  | {
      type: "form_submit";
      action_id: string;
      block_id?: string;
      values: AdminFormValues;
    };

export function usePluginAdminAction(
  installId: string | null,
  page: string,
  query: AdminQuery | undefined
) {
  const { api } = useAdminApi();

  const mutation = useMutation<
    AdminBlockResponse,
    AdminApiError,
    PluginAdminActionArgs
  >({
    mutationFn: (arg) => {
      if (!api || !installId) {
        return Promise.reject(
          new AdminApiError(0, {
            type: "invalid_request",
            message: "Select a plugin page first.",
          })
        );
      }
      return api.plugins.admin.action<AdminBlockResponse>(installId, {
        ...arg,
        page,
        query,
      });
    },
  });

  return {
    runAction: mutation.mutateAsync,
    isRunning: mutation.isPending,
    error: mutation.error,
  };
}
