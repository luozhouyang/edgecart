import { Button } from "@/components/ui/button";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { AdminRequest } from "@edgecart/admin-api";
import {
  CAMPAIGN_BUDGET_TYPES,
  PROMOTION_RULE_OPERATORS,
  PROMOTION_STATUSES,
} from "@edgecart/contract";
import type {
  CampaignDTO,
  PromotionDTO,
  PromotionRuleDTO,
  PromotionRuleOperator,
  PromotionStatus,
  UpdateCampaignRequest,
  UpdatePromotionRequest,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { BadgePercent, Megaphone, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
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
  const [editingPromotion, setEditingPromotion] = useState<PromotionDTO | null>(
    null
  );
  const [editingCampaign, setEditingCampaign] = useState<CampaignDTO | null>(
    null
  );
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
          applicationMethod: {
            type: "percentage",
            targetType: "order",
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
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setEditingPromotion(promotion)}
                            className="text-muted-foreground hover:text-foreground"
                            aria-label="Edit promotion"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removePromotion(promotion.id)}
                            className="text-muted-foreground hover:text-destructive"
                            aria-label="Delete promotion"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </span>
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
                  <span className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingCampaign(campaign)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={`Edit ${campaign.name}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeCampaign(campaign.id)}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`Delete ${campaign.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {editingPromotion && request ? (
        <PromotionEditDialog
          promotion={editingPromotion}
          campaigns={campaignData?.campaigns ?? []}
          request={request}
          onClose={() => setEditingPromotion(null)}
          onSaved={mutatePromotions}
        />
      ) : null}

      {editingCampaign && request ? (
        <CampaignEditDialog
          campaign={editingCampaign}
          request={request}
          onClose={() => setEditingCampaign(null)}
          onSaved={mutateCampaigns}
        />
      ) : null}
    </div>
  );
}

interface EditableRule {
  attribute: string;
  operator: PromotionRuleOperator;
  values: (string | number)[];
}

function ruleKey(rule: {
  attribute: string;
  operator: string;
  values: (string | number)[];
}): string {
  return `${rule.attribute}\u0000${rule.operator}\u0000${JSON.stringify(rule.values)}`;
}

function formatRule(rule: PromotionRuleDTO): EditableRule {
  return {
    attribute: rule.attribute,
    operator: rule.operator as PromotionRuleOperator,
    values: rule.values,
  };
}

function parseRules(text: string): EditableRule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Rules must be valid JSON.");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("Rules must be a JSON array.");
  }

  return parsed.map((entry, index) => {
    const label = `Rule ${index + 1}`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`${label} must be an object.`);
    }

    const record = entry as Record<string, unknown>;
    if (typeof record.attribute !== "string" || !record.attribute.trim()) {
      throw new Error(`${label} needs a non-empty attribute.`);
    }
    if (
      typeof record.operator !== "string" ||
      !PROMOTION_RULE_OPERATORS.includes(
        record.operator as PromotionRuleOperator
      )
    ) {
      throw new Error(
        `${label} operator must be one of: ${PROMOTION_RULE_OPERATORS.join(", ")}.`
      );
    }
    if (!Array.isArray(record.values) || record.values.length === 0) {
      throw new Error(`${label} needs a non-empty values array.`);
    }

    const values = record.values.filter(
      (value): value is string | number =>
        typeof value === "string" || typeof value === "number"
    );
    if (values.length !== record.values.length) {
      throw new Error(`${label} values must be strings or numbers.`);
    }

    return {
      attribute: record.attribute,
      operator: record.operator as PromotionRuleOperator,
      values,
    };
  });
}

function toIsoOrNull(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    throw new Error(
      "Use a valid ISO timestamp, for example 2026-12-01T00:00:00.000Z."
    );
  }
  return date.toISOString();
}

function PromotionEditDialog({
  promotion,
  campaigns,
  request,
  onClose,
  onSaved,
}: {
  promotion: PromotionDTO;
  campaigns: CampaignDTO[];
  request: AdminRequest;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [form, setForm] = useState({
    code: promotion.code ?? "",
    status: promotion.status,
    limit: promotion.limit === null ? "" : String(promotion.limit),
    campaignId: promotion.campaignId ?? "",
    isAutomatic: promotion.isAutomatic,
    isTaxInclusive: promotion.isTaxInclusive,
    rules: JSON.stringify(promotion.rules.map(formatRule), null, 2),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!saving) {
      onClose();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) {
      return;
    }

    setError(null);
    setSaving(true);

    try {
      const limit = form.limit.trim();
      if (limit && (!/^\d+$/.test(limit) || Number(limit) <= 0)) {
        throw new Error("Usage limit must be a positive whole number.");
      }

      const desiredRules = parseRules(form.rules);
      const payload: UpdatePromotionRequest = {
        status: form.status as PromotionStatus,
        isAutomatic: form.isAutomatic,
        isTaxInclusive: form.isTaxInclusive,
        limit: limit ? Number(limit) : null,
        campaignId: form.campaignId || null,
        ...(form.code.trim() ? { code: form.code.trim() } : {}),
      };

      await request(`/promotions/${promotion.id}`, { body: payload });

      const existingKeys = new Set(promotion.rules.map(ruleKey));
      const desiredKeys = new Set(desiredRules.map(ruleKey));

      for (const rule of promotion.rules) {
        if (!desiredKeys.has(ruleKey(rule))) {
          await request(`/promotion-rules/${rule.id}`, { method: "DELETE" });
        }
      }
      for (const rule of desiredRules) {
        if (!existingKeys.has(ruleKey(rule))) {
          await request(`/promotions/${promotion.id}/rules`, {
            body: rule,
          });
        }
      }

      await onSaved();
      onClose();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current && !saving) {
          onClose();
        }
      }}
      className="m-0 ml-auto h-dvh w-[min(36rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            Edit promotion
          </h2>
          <p className="text-sm text-muted-foreground">
            Change availability, usage limits, campaign membership and rules.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Code</span>
              <input
                value={form.code}
                onChange={(event) => updateField("code", event.target.value)}
                placeholder="Automatic"
                maxLength={64}
                className="h-8 rounded-md border bg-transparent px-2 uppercase"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Status</span>
              <select
                value={form.status}
                onChange={(event) => updateField("status", event.target.value)}
                className="h-8 rounded-md border bg-transparent px-2"
              >
                {PROMOTION_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Usage limit</span>
              <input
                value={form.limit}
                onChange={(event) => updateField("limit", event.target.value)}
                inputMode="numeric"
                placeholder="Unlimited"
                className="h-8 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Campaign</span>
              <select
                value={form.campaignId}
                onChange={(event) =>
                  updateField("campaignId", event.target.value)
                }
                className="h-8 rounded-md border bg-transparent px-2"
              >
                <option value="">No campaign</option>
                {campaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>
                    {campaign.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.isAutomatic}
                onChange={(event) =>
                  updateField("isAutomatic", event.target.checked)
                }
              />
              Automatic
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.isTaxInclusive}
                onChange={(event) =>
                  updateField("isTaxInclusive", event.target.checked)
                }
              />
              Tax inclusive
            </label>
          </div>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">
              Rules JSON (attribute, operator, values)
            </span>
            <textarea
              value={form.rules}
              onChange={(event) => updateField("rules", event.target.value)}
              rows={9}
              spellCheck={false}
              className="w-full resize-y rounded-md border bg-transparent px-2 py-1.5 font-mono text-xs"
            />
          </label>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t p-5">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

function CampaignEditDialog({
  campaign,
  request,
  onClose,
  onSaved,
}: {
  campaign: CampaignDTO;
  request: AdminRequest;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [form, setForm] = useState({
    name: campaign.name,
    description: campaign.description ?? "",
    campaignIdentifier: campaign.campaignIdentifier ?? "",
    budgetType: campaign.budget?.type ?? "",
    budgetLimit:
      campaign.budget?.limit === null || campaign.budget?.limit === undefined
        ? ""
        : String(campaign.budget.limit),
    budgetUsed: campaign.budget ? String(campaign.budget.used) : "",
    startsAt: campaign.startsAt ?? "",
    endsAt: campaign.endsAt ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!saving) {
      onClose();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) {
      return;
    }

    setError(null);
    setSaving(true);

    try {
      const payload: UpdateCampaignRequest = {
        name: form.name.trim(),
        description: form.description.trim() || null,
        campaignIdentifier: form.campaignIdentifier.trim() || null,
        startsAt: toIsoOrNull(form.startsAt),
        endsAt: toIsoOrNull(form.endsAt),
      };

      if (form.budgetType) {
        const limit = form.budgetLimit.trim();
        if (limit && (!/^\d+$/.test(limit) || Number(limit) <= 0)) {
          throw new Error("Budget limit must be a positive whole number.");
        }
        const used = form.budgetUsed.trim();
        if (used && (!/^\d+$/.test(used) || Number(used) < 0)) {
          throw new Error("Budget used must be a non-negative whole number.");
        }

        payload.budgetType = form.budgetType as "spend" | "usage";
        payload.budgetLimit = limit ? Number(limit) : null;
        if (used) {
          payload.budgetUsed = Number(used);
        }
      } else {
        payload.budgetType = null;
        payload.budgetLimit = null;
      }

      await request(`/campaigns/${campaign.id}`, { body: payload });
      await onSaved();
      onClose();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current && !saving) {
          onClose();
        }
      }}
      className="m-0 ml-auto h-dvh w-[min(32rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            Edit campaign
          </h2>
          <p className="text-sm text-muted-foreground">
            Campaign budgets gate the promotions that belong to them.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Name</span>
            <input
              value={form.name}
              onChange={(event) => updateField("name", event.target.value)}
              required
              maxLength={120}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Identifier</span>
            <input
              value={form.campaignIdentifier}
              onChange={(event) =>
                updateField("campaignIdentifier", event.target.value)
              }
              maxLength={120}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Description</span>
            <textarea
              value={form.description}
              onChange={(event) =>
                updateField("description", event.target.value)
              }
              rows={2}
              maxLength={500}
              className="w-full resize-y rounded-md border bg-transparent px-2 py-1.5"
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Budget type</span>
              <select
                value={form.budgetType}
                onChange={(event) =>
                  updateField("budgetType", event.target.value)
                }
                className="h-8 rounded-md border bg-transparent px-2"
              >
                <option value="">No budget</option>
                {CAMPAIGN_BUDGET_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Limit</span>
              <input
                value={form.budgetLimit}
                onChange={(event) =>
                  updateField("budgetLimit", event.target.value)
                }
                inputMode="numeric"
                disabled={!form.budgetType}
                className="h-8 rounded-md border bg-transparent px-2 disabled:opacity-50"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Used</span>
              <input
                value={form.budgetUsed}
                onChange={(event) =>
                  updateField("budgetUsed", event.target.value)
                }
                inputMode="numeric"
                disabled={!form.budgetType}
                className="h-8 rounded-md border bg-transparent px-2 disabled:opacity-50"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Starts at (ISO)</span>
            <input
              value={form.startsAt}
              onChange={(event) => updateField("startsAt", event.target.value)}
              placeholder="2026-12-01T00:00:00.000Z"
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Ends at (ISO)</span>
            <input
              value={form.endsAt}
              onChange={(event) => updateField("endsAt", event.target.value)}
              placeholder="2027-01-01T00:00:00.000Z"
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t p-5">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
