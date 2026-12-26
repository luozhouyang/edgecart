import { useState } from "react";
import useSWR from "swr";

import type {
  CommerceRuleKind,
  CommerceRuleSetDTO,
  CommerceSimulationResponse,
  CreateCommerceRuleSetRequest,
  SimulateCommerceRulesRequest,
} from "@edgecart/contract";
import { useAdminRequest } from "@/hooks/use-admin-request";

export interface CommerceRuleSetListResponse {
  ruleSets: CommerceRuleSetDTO[];
  active: CommerceRuleSetDTO | null;
}

export interface CommerceRuleSetResponse {
  commerceRuleSet: CommerceRuleSetDTO;
}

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
  const { storeId, request } = useAdminRequest();
  const basePath = kind === "discount" ? "/discount-rules" : "/checkout-rules";
  const { data, error, isLoading, mutate } =
    useSWR<CommerceRuleSetListResponse>(
      storeId ? ["commerce-rules", kind, storeId] : null,
      () => request!<CommerceRuleSetListResponse>(basePath),
      { revalidateOnFocus: false }
    );
  const [pendingAction, setPendingAction] =
    useState<CommercePendingAction>(null);

  function requireRequest() {
    if (!request) {
      throw new Error(`Select a store before editing ${kind} rules`);
    }
    return request;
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
      const result = await requireRequest()<CommerceRuleSetResponse>(
        basePath,
        { method: "POST", body: document }
      );
      await mutate();
      return result.commerceRuleSet;
    });
  }

  async function activate(id: string): Promise<CommerceRuleSetDTO> {
    return run(`activate:${id}`, async () => {
      const result = await requireRequest()<CommerceRuleSetResponse>(
        `${basePath}/${encodeURIComponent(id)}/activate`,
        { method: "POST" }
      );
      await mutate();
      return result.commerceRuleSet;
    });
  }

  async function archive(id: string): Promise<CommerceRuleSetDTO> {
    return run(`archive:${id}`, async () => {
      const result = await requireRequest()<CommerceRuleSetResponse>(
        `${basePath}/${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      await mutate();
      return result.commerceRuleSet;
    });
  }

  async function simulate(
    input: SimulateCommerceRulesRequest
  ): Promise<CommerceSimulationResponse> {
    return run("simulate", () =>
      requireRequest()<CommerceSimulationResponse>(
        `${basePath}/simulate`,
        { method: "POST", body: input }
      )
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
