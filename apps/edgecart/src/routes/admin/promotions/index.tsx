import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { CampaignDTO, PromotionDTO } from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { BadgePercent, Megaphone, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/promotions/")({
  head: () => ({ meta: [{ title: "Promotions — EdgeCart" }] }),
  component: PromotionsPage,
});

interface PromotionListResponse {
  promotions: PromotionDTO[];
}

interface CampaignListResponse {
  campaigns: CampaignDTO[];
}

function PromotionsPage() {
  const { currentStoreId } = useCurrentStore();
  const { request } = useAdminRequest();
  const {
    data: promotionData,
    error: promotionError,
    mutate: mutatePromotions,
  } = useSWR<PromotionListResponse>(
    currentStoreId ? ["admin-promotions", currentStoreId] : null,
    () => request!<PromotionListResponse>("/promotions"),
    { revalidateOnFocus: false }
  );
  const {
    data: campaignData,
    error: campaignError,
    mutate: mutateCampaigns,
  } = useSWR<CampaignListResponse>(
    currentStoreId ? ["admin-campaigns", currentStoreId] : null,
    () => request!<CampaignListResponse>("/campaigns"),
    { revalidateOnFocus: false }
  );

  const [code, setCode] = useState("");
  const [percent, setPercent] = useState("10");
  const [campaignName, setCampaignName] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its promotions.
      </div>
    );
  }

  async function addPromotion(event: FormEvent) {
    event.preventDefault();
    if (!code.trim()) return;
    const value = Number(percent);
    if (!Number.isFinite(value) || value <= 0 || value > 100) {
      setError("Percentage must be between 0 and 100.");
      return;
    }
    setError(null);
    try {
      await request!("/promotions", {
        body: {
          code: code.trim().toUpperCase(),
          status: "active",
          application_method: {
            type: "percentage",
            target_type: "order",
            value,
          },
        },
      });
      setCode("");
      await mutatePromotions();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removePromotion(id: string) {
    if (!window.confirm("Delete this promotion?")) return;
    setError(null);
    try {
      await request!(`/promotions/${id}`, { method: "DELETE" });
      await mutatePromotions();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function addCampaign(event: FormEvent) {
    event.preventDefault();
    if (!campaignName.trim()) return;
    setError(null);
    try {
      await request!("/campaigns", {
        body: { name: campaignName.trim() },
      });
      setCampaignName("");
      await mutateCampaigns();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removeCampaign(id: string) {
    if (!window.confirm("Delete this campaign?")) return;
    setError(null);
    try {
      await request!(`/campaigns/${id}`, { method: "DELETE" });
      await mutateCampaigns();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div>
        <h1 className="text-2xl font-bold">Promotions</h1>
        <p className="text-sm text-muted-foreground">
          Code and automatic discounts. Promotions are evaluated by the cart.
        </p>
      </div>

      {(error || promotionError || campaignError) && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ?? adminErrorMessage(promotionError ?? campaignError)}
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <section className="space-y-4 rounded-lg border bg-card p-5 xl:col-span-2">
          <div className="flex items-center gap-2">
            <BadgePercent className="h-4 w-4" />
            <h2 className="text-base font-semibold">Promotions</h2>
          </div>
          <form
            onSubmit={addPromotion}
            className="flex flex-wrap items-end gap-2 border-b pb-4"
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Code</span>
              <input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
                placeholder="SAVE10"
                className="h-8 w-36 rounded-md border bg-transparent px-2 uppercase"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Order discount %</span>
              <input
                value={percent}
                onChange={(event) => setPercent(event.target.value)}
                inputMode="decimal"
                className="h-8 w-24 rounded-md border bg-transparent px-2"
              />
            </label>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add
            </button>
          </form>

          {!promotionData ? (
            <div className="h-32 animate-pulse rounded-md bg-muted" />
          ) : promotionData.promotions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No promotions yet.
            </p>
          ) : (
            <div className="overflow-hidden rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Code</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Used</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {promotionData.promotions.map((promotion) => (
                    <tr key={promotion.id}>
                      <td className="px-3 py-2 font-medium">
                        {promotion.code ?? "Automatic"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {promotion.type}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {promotion.status}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {promotion.used}
                        {promotion.limit ? ` / ${promotion.limit}` : ""}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => removePromotion(promotion.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label="Delete promotion"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="space-y-4 rounded-lg border bg-card p-5">
          <div className="flex items-center gap-2">
            <Megaphone className="h-4 w-4" />
            <h2 className="text-base font-semibold">Campaigns</h2>
          </div>
          <form onSubmit={addCampaign} className="flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Name</span>
              <input
                value={campaignName}
                onChange={(event) => setCampaignName(event.target.value)}
                required
                className="h-8 rounded-md border bg-transparent px-2"
              />
            </label>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add
            </button>
          </form>
          <div className="divide-y rounded-md border">
            {(campaignData?.campaigns ?? []).length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No campaigns yet.
              </p>
            ) : (
              campaignData?.campaigns.map((campaign) => (
                <div
                  key={campaign.id}
                  className="flex items-center justify-between px-3 py-2 text-sm"
                >
                  <span>
                    <span className="font-medium">{campaign.name}</span>
                    {campaign.budget && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        budget {campaign.budget.used}/{campaign.budget.limit}
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeCampaign(campaign.id)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${campaign.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
