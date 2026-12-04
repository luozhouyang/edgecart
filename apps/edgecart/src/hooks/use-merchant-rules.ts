import { useState } from "react";
import useSWR from "swr";

import type {
  CreateMerchantRuleSetRequest,
  MerchantRuleSetDTO,
  MerchantSimulationResponse,
  SimulateMerchantRulesRequest,
} from "@edgecart/contract";
import { useAdminRequest } from "@/hooks/use-admin-request";

export interface MerchantRuleSetListResponse {
  ruleSets: MerchantRuleSetDTO[];
  active: MerchantRuleSetDTO | null;
}

export interface MerchantRuleSetResponse {
  merchantRuleSet: MerchantRuleSetDTO;
}

export type MerchantRuleDocumentRequest = CreateMerchantRuleSetRequest;

export type MerchantPendingAction =
  | "save"
  | `activate:${string}`
  | `archive:${string}`
  | "simulate"
  | null;

/**
 * Admin data client for merchant rule sets. Every mutation refreshes the list
 * so version history and the active pointer always reflect the server.
 */
export function useMerchantRules() {
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<MerchantRuleSetListResponse>(
    storeId ? ["merchant-rules", storeId] : null,
    () => request!<MerchantRuleSetListResponse>("/merchant-rules"),
    { revalidateOnFocus: false }
  );
  const [pendingAction, setPendingAction] =
    useState<MerchantPendingAction>(null);

  function requireRequest() {
    if (!request) {
      throw new Error("Select a store before editing merchant rules");
    }
    return request;
  }

  async function run<T>(
    action: Exclude<MerchantPendingAction, null>,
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
    document: MerchantRuleDocumentRequest
  ): Promise<MerchantRuleSetDTO> {
    return run("save", async () => {
      const result = await requireRequest()<MerchantRuleSetResponse>(
        "/merchant-rules",
        { method: "POST", body: document }
      );
      await mutate();
      return result.merchantRuleSet;
    });
  }

  async function activate(id: string): Promise<MerchantRuleSetDTO> {
    return run(`activate:${id}`, async () => {
      const result = await requireRequest()<MerchantRuleSetResponse>(
        `/merchant-rules/${encodeURIComponent(id)}/activate`,
        { method: "POST" }
      );
      await mutate();
      return result.merchantRuleSet;
    });
  }

  async function archive(id: string): Promise<MerchantRuleSetDTO> {
    return run(`archive:${id}`, async () => {
      const result = await requireRequest()<MerchantRuleSetResponse>(
        `/merchant-rules/${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      await mutate();
      return result.merchantRuleSet;
    });
  }

  async function simulate(
    input: SimulateMerchantRulesRequest
  ): Promise<MerchantSimulationResponse> {
    return run("simulate", () =>
      requireRequest()<MerchantSimulationResponse>("/merchant-rules/simulate", {
        method: "POST",
        body: input,
      })
    );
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
