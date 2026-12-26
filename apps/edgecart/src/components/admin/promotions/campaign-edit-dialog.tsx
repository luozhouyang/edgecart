import { Button } from "@/components/ui/button";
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
import { CAMPAIGN_BUDGET_TYPES } from "@edgecart/contract";
import type {
  CampaignDTO,
  UpdateCampaignRequest,
} from "@edgecart/contract";
import { useId, useState, type CSSProperties, type FormEvent } from "react";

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

export function CampaignEditDialog({
  campaign,
  onClose,
  onSaved,
}: {
  campaign: CampaignDTO;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useAdminApi();
  const nameId = useId();
  const identifierId = useId();
  const descriptionId = useId();
  const budgetTypeId = useId();
  const budgetLimitId = useId();
  const budgetUsedId = useId();
  const startsAtId = useId();
  const endsAtId = useId();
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

      if (!api) throw new Error("Select a store before editing campaigns.");
      await api.campaigns.update(campaign.id, {
        ...payload,
        updatedAt: campaign.updatedAt,
      });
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
          { "--drawer-content-width": "min(32rem, 100vw)" } as CSSProperties
        }
      >
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DrawerHeader className="space-y-1 border-b p-5 text-left">
            <DrawerTitle className="text-lg font-semibold">
              Edit campaign
            </DrawerTitle>
            <DrawerDescription className="text-sm text-muted-foreground">
              Campaign budgets gate the promotions that belong to them.
            </DrawerDescription>
          </DrawerHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={nameId} className="text-muted-foreground">
                Name
              </Label>
              <Input
                id={nameId}
                value={form.name}
                onChange={(event) => updateField("name", event.target.value)}
                required
                maxLength={120}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={identifierId} className="text-muted-foreground">
                Identifier
              </Label>
              <Input
                id={identifierId}
                value={form.campaignIdentifier}
                onChange={(event) =>
                  updateField("campaignIdentifier", event.target.value)
                }
                maxLength={120}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={descriptionId} className="text-muted-foreground">
                Description
              </Label>
              <Textarea
                id={descriptionId}
                value={form.description}
                onChange={(event) =>
                  updateField("description", event.target.value)
                }
                rows={2}
                maxLength={500}
                className="resize-y"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={budgetTypeId} className="text-muted-foreground">
                  Budget type
                </Label>
                <SelectField
                  id={budgetTypeId}
                  value={form.budgetType}
                  onValueChange={(next) =>
                    updateField("budgetType", next as typeof form.budgetType)
                  }
                  options={[
                    { value: "", label: "No budget" },
                    ...CAMPAIGN_BUDGET_TYPES.map((type) => ({
                      value: type,
                      label: type,
                    })),
                  ]}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={budgetLimitId} className="text-muted-foreground">
                  Limit
                </Label>
                <Input
                  id={budgetLimitId}
                  value={form.budgetLimit}
                  onChange={(event) =>
                    updateField("budgetLimit", event.target.value)
                  }
                  inputMode="numeric"
                  disabled={!form.budgetType}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={budgetUsedId} className="text-muted-foreground">
                  Used
                </Label>
                <Input
                  id={budgetUsedId}
                  value={form.budgetUsed}
                  onChange={(event) =>
                    updateField("budgetUsed", event.target.value)
                  }
                  inputMode="numeric"
                  disabled={!form.budgetType}
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={startsAtId} className="text-muted-foreground">
                Starts at (ISO)
              </Label>
              <Input
                id={startsAtId}
                value={form.startsAt}
                onChange={(event) =>
                  updateField("startsAt", event.target.value)
                }
                placeholder="2026-12-01T00:00:00.000Z"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={endsAtId} className="text-muted-foreground">
                Ends at (ISO)
              </Label>
              <Input
                id={endsAtId}
                value={form.endsAt}
                onChange={(event) => updateField("endsAt", event.target.value)}
                placeholder="2027-01-01T00:00:00.000Z"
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
