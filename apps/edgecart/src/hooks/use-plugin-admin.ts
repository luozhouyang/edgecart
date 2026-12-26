import { useAdminApi } from "@/hooks/use-admin-api";
import { AdminApiError } from "@/lib/admin/api";
import type {
  AdminBlockResponse,
  AdminFormValues,
  AdminQuery,
} from "@edgecart/plugin-blocks";
import type { PluginHookResultValue } from "@edgecart/plugin-sdk";
import useSWR from "swr";
import useSWRMutation from "swr/mutation";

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
  const key =
    storeId && api && installId && enabled
      ? pageKey(storeId, installId, page, query)
      : null;

  const { data, error, isLoading, mutate } = useSWR<
    AdminBlockResponse,
    AdminApiError
  >(
    key,
    () =>
      api!.plugins.admin.page<AdminBlockResponse>(installId!, page, query),
    { revalidateOnFocus: false }
  );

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
  const { storeId, api } = useAdminApi();
  const key =
    storeId && api && installId
      ? (["admin-plugin-action", storeId, installId, page] as const)
      : null;

  const mutation = useSWRMutation<
    AdminBlockResponse,
    AdminApiError,
    typeof key,
    PluginAdminActionArgs
  >(
    key,
    (_mutationKey, { arg }) =>
      api!.plugins.admin.action<AdminBlockResponse>(installId!, {
        ...arg,
        page,
        query,
      })
  );

  return {
    runAction: mutation.trigger,
    isRunning: mutation.isMutating,
    error: mutation.error,
  };
}
