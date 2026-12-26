import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SelectField } from "@/components/common/select-field";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  diffPromotionRules,
  formatRule,
  parseRules,
} from "@/lib/admin/promotion-rule-editor";
import { PROMOTION_STATUSES } from "@edgecart/contract";
import type {
  CampaignDTO,
  PromotionDTO,
  PromotionStatus,
  UpdatePromotionRequest,
} from "@edgecart/contract";
import { useId, useState, type CSSProperties, type FormEvent } from "react";

export function PromotionEditDialog({
  promotion,
  campaigns,
  onClose,
  onSaved,
}: {
  promotion: PromotionDTO;
  campaigns: CampaignDTO[];
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useAdminApi();
  const codeId = useId();
  const statusId = useId();
  const limitId = useId();
  const campaignId = useId();
  const automaticId = useId();
  const taxInclusiveId = useId();
  const rulesId = useId();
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

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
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
      const trimmedCode = form.code.trim();
      const payload: UpdatePromotionRequest = {
        status: form.status as PromotionStatus,
        isAutomatic: form.isAutomatic,
        isTaxInclusive: form.isTaxInclusive,
        limit: limit ? Number(limit) : null,
        campaignId: form.campaignId || null,
        // An empty field clears the code instead of leaving the old one.
        code: trimmedCode ? trimmedCode : null,
      };

      if (!api) throw new Error("Select a store before editing promotions.");
      await api.promotions.update(promotion.id, {
        ...payload,
        updatedAt: promotion.updatedAt,
      });

      // The API has no bulk rule replacement or rule update endpoint. The
      // helper keeps changed ids in both lists, and create runs before delete
      // so a rejected create leaves the existing rules intact. A failure after
      // some creates but before the deletes can still leave a partial set; the
      // dialog keeps the JSON and reports the error. Known limitation until
      // rules get an atomic replace endpoint.
      const { toCreate, toDelete } = diffPromotionRules(
        promotion.rules,
        desiredRules
      );

      for (const rule of toCreate) {
        const { id: _id, ...body } = rule;
        await api.promotions.createRule(promotion.id, body);
      }
      for (const ruleId of toDelete) {
        await api.promotions.deleteRule(ruleId);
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
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose();
        }
      }}
    >
      <DrawerContent
        style={
          { "--drawer-content-width": "min(36rem, 100vw)" } as CSSProperties
        }
      >
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DrawerHeader className="space-y-1 border-b p-5 text-left">
            <DrawerTitle className="text-lg font-semibold">
              Edit promotion
            </DrawerTitle>
            <DrawerDescription className="text-sm text-muted-foreground">
              Change availability, usage limits, campaign membership and rules.
            </DrawerDescription>
          </DrawerHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={codeId} className="text-muted-foreground">
                  Code
                </Label>
                <Input
                  id={codeId}
                  value={form.code}
                  onChange={(event) => updateField("code", event.target.value)}
                  placeholder={form.isAutomatic ? "Automatic" : "No code"}
                  maxLength={64}
                  className="uppercase"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={statusId} className="text-muted-foreground">
                  Status
                </Label>
                <SelectField
                  id={statusId}
                  value={form.status}
                  onValueChange={(next) =>
                    updateField("status", next as PromotionStatus)
                  }
                  options={PROMOTION_STATUSES.map((status) => ({
                    value: status,
                    label: status,
                  }))}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={limitId} className="text-muted-foreground">
                  Usage limit
                </Label>
                <Input
                  id={limitId}
                  value={form.limit}
                  onChange={(event) => updateField("limit", event.target.value)}
                  inputMode="numeric"
                  placeholder="Unlimited"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={campaignId} className="text-muted-foreground">
                  Campaign
                </Label>
                <SelectField
                  id={campaignId}
                  value={form.campaignId}
                  onValueChange={(next) => updateField("campaignId", next)}
                  options={[
                    { value: "", label: "No campaign" },
                    ...campaigns.map((campaign) => ({
                      value: campaign.id,
                      label: campaign.name,
                    })),
                  ]}
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4">
              <div className="flex items-center gap-2">
                <Checkbox
                  id={automaticId}
                  checked={form.isAutomatic}
                  onCheckedChange={(checked) =>
                    updateField("isAutomatic", checked === true)
                  }
                />
                <Label htmlFor={automaticId}>Automatic</Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id={taxInclusiveId}
                  checked={form.isTaxInclusive}
                  onCheckedChange={(checked) =>
                    updateField("isTaxInclusive", checked === true)
                  }
                />
                <Label htmlFor={taxInclusiveId}>Tax inclusive</Label>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={rulesId} className="text-muted-foreground">
                Rules JSON (attribute, operator, values)
              </Label>
              <Textarea
                id={rulesId}
                value={form.rules}
                onChange={(event) => updateField("rules", event.target.value)}
                rows={9}
                spellCheck={false}
                className="resize-y font-mono text-xs"
              />
            </div>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <DrawerFooter className="mx-0 mb-0 flex-row justify-end rounded-none border-t bg-transparent p-5">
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
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
