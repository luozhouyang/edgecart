import { useAdminRequest } from "@/hooks/use-admin-request";
import {
  AdminApiError,
  createAdminRequest,
  type AdminRequestOptions,
} from "@/lib/admin/api";
import type {
  AdminBlockResponse,
  AdminFormValues,
  AdminQuery,
} from "@edgecart/plugin-blocks";
import type { PluginHookResultValue } from "@edgecart/plugin-sdk";
import useSWR from "swr";
import useSWRMutation from "swr/mutation";

interface PluginAdminEnvelope {
  plugin_admin: AdminBlockResponse;
}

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

function asAdminApiError<T>(error: T): AdminApiError {
  if (error instanceof AdminApiError) {
    return error;
  }
  return new AdminApiError(0, {
    type: "network_error",
    message:
      error instanceof Error && error.message
        ? error.message
        : "The console request could not be completed.",
  });
}

async function adminConsoleRequest<T>(
  storeId: string,
  path: string,
  options: AdminRequestOptions
): Promise<T> {
  try {
    return await createAdminRequest(storeId)<T>(path, options);
  } catch (error) {
    throw asAdminApiError(error);
  }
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
  const { storeId, request } = useAdminRequest();
  const key =
    storeId && installId && enabled
      ? pageKey(storeId, installId, page, query)
      : null;

  const { data, error, isLoading, mutate } = useSWR<
    AdminBlockResponse,
    AdminApiError
  >(
    key,
    async () => {
      try {
        const response = await request!<PluginAdminEnvelope>(
          `/plugins/installs/${encodeURIComponent(installId!)}/admin/page`,
          {
            method: "POST",
            body: { type: "page_load", page, query },
          }
        );
        return response.plugin_admin;
      } catch (requestError) {
        throw asAdminApiError(requestError);
      }
    },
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
  const { storeId } = useAdminRequest();
  const key =
    storeId && installId
      ? (["admin-plugin-action", storeId, installId, page] as const)
      : null;

  const mutation = useSWRMutation<
    AdminBlockResponse,
    AdminApiError,
    typeof key,
    PluginAdminActionArgs
  >(
    key,
    async (mutationKey, { arg }) => {
      const [, mutationStoreId, mutationInstallId] = mutationKey;
      const response = await adminConsoleRequest<PluginAdminEnvelope>(
        mutationStoreId,
        `/plugins/installs/${encodeURIComponent(mutationInstallId)}/admin/action`,
        {
          method: "POST",
          body: { ...arg, page, query },
        }
      );
      return response.plugin_admin;
    }
  );

  return {
    runAction: mutation.trigger,
    isRunning: mutation.isMutating,
    error: mutation.error,
  };
}
