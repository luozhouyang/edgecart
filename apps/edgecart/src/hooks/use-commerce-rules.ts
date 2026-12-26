import { useAdminApi } from "@/hooks/use-admin-api";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type {
  CommerceRuleKind,
  CommerceRuleSetDTO,
  CommerceSimulationResponse,
  CreateCommerceRuleSetRequest,
  SimulateCommerceRulesRequest,
} from "@edgecart/contract";

export type CommerceRuleDocumentRequest = CreateCommerceRuleSetRequest;

export type CommercePendingAction =
  | "save"
  | `activate:${string}`
  | `archive:${string}`
  | "simulate"
  | null;

/**
 * Admin data client for one commerce rule kind. Every mutation refreshes the
 * list so version history and the active pointer always reflect the server.
 */
export function useCommerceRules(kind: CommerceRuleKind) {
  const { storeId, api } = useAdminApi();
  const {
    data,
    error,
    isLoading,
    refetch: mutate,
  } = useQuery<{
    ruleSets: CommerceRuleSetDTO[];
    active: CommerceRuleSetDTO | null;
  }>({
    queryKey: ["commerce-rules", kind, storeId ?? "none"],
    queryFn: () => api!.commerceRules.list(kind),
    enabled: Boolean(storeId && api),
  });
  const [pendingAction, setPendingAction] =
    useState<CommercePendingAction>(null);

  function requireApi() {
    if (!api) {
      throw new Error(`Select a store before editing ${kind} rules`);
    }
    return api.commerceRules;
  }

  async function run<T>(
    action: Exclude<CommercePendingAction, null>,
    task: () => Promise<T>
  ): Promise<T> {
    setPendingAction(action);
    try {
      return await task();
    } finally {
      setPendingAction(null);
    }
  }

  async function saveDraft(
    document: CommerceRuleDocumentRequest
  ): Promise<CommerceRuleSetDTO> {
    return run("save", async () => {
      const result = await requireApi().create(kind, document);
      await mutate();
      return result;
    });
  }

  async function activate(id: string): Promise<CommerceRuleSetDTO> {
    return run(`activate:${id}`, async () => {
      const result = await requireApi().activate(kind, id);
      await mutate();
      return result;
    });
  }

  async function archive(id: string): Promise<CommerceRuleSetDTO> {
    return run(`archive:${id}`, async () => {
      const result = await requireApi().archive(kind, id);
      await mutate();
      return result;
    });
  }

  async function simulate(
    input: SimulateCommerceRulesRequest
  ): Promise<CommerceSimulationResponse> {
    return run("simulate", () => requireApi().simulate(kind, input));
  }

  return {
    storeId,
    ruleSets: data?.ruleSets ?? [],
    active: data?.active ?? null,
    isLoading,
    error,
    mutate,
    pendingAction,
    saveDraft,
    activate,
    archive,
    simulate,
  };
}
