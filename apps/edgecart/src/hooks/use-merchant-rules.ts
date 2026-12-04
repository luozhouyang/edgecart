import { useState } from "react";
import useSWR from "swr";

import type { HostCartAdjustment } from "@edgecart/contract";
import type { MerchantRuleSetDTO } from "@edgecart/contract";
import type { MerchantRuleDocumentInput, MerchantRuleInput } from "@edgecart/contract";
import { useAdminRequest } from "@/hooks/use-admin-request";

export interface MerchantRuleSetListResponse {
  rule_sets: MerchantRuleSetDTO[];
  active: MerchantRuleSetDTO | null;
}

export interface MerchantRuleSetResponse {
  merchant_rule_set: MerchantRuleSetDTO;
}

export interface MerchantTotals {
  item_total: number;
  item_subtotal: number;
  shipping_total: number;
  shipping_subtotal: number;
  discount_total: number;
  tax_total: number;
  subtotal: number;
  total: number;
}

export interface MerchantSimulationResponse {
  cart_id: string;
  rule_set_id: string | null;
  currency_code: string;
  adjustments: HostCartAdjustment[];
  block: { ruleId: string; reason: string } | null;
  matched: string[];
  dropped: { ruleId: string; reason: string }[];
  totals: MerchantTotals;
  original_totals: MerchantTotals;
}

export type MerchantRuleDocumentRequest =
  | MerchantRuleDocumentInput
  | MerchantRuleInput[];

export interface MerchantSimulationInput {
  rules?: MerchantRuleInput[];
  rule_set_id?: string;
  cart_id: string;
}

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
      return result.merchant_rule_set;
    });
  }

  async function activate(id: string): Promise<MerchantRuleSetDTO> {
    return run(`activate:${id}`, async () => {
      const result = await requireRequest()<MerchantRuleSetResponse>(
        `/merchant-rules/${encodeURIComponent(id)}/activate`,
        { method: "POST" }
      );
      await mutate();
      return result.merchant_rule_set;
    });
  }

  async function archive(id: string): Promise<MerchantRuleSetDTO> {
    return run(`archive:${id}`, async () => {
      const result = await requireRequest()<MerchantRuleSetResponse>(
        `/merchant-rules/${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      await mutate();
      return result.merchant_rule_set;
    });
  }

  async function simulate(
    input: MerchantSimulationInput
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
    ruleSets: data?.rule_sets ?? [],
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
