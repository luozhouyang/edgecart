import { CampaignEditDialog } from "@/components/admin/promotions/campaign-edit-dialog";
import { PromotionEditDialog } from "@/components/admin/promotions/promotion-edit-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { CampaignDTO, PromotionDTO } from "@edgecart/contract";
import { BadgePercent, Megaphone, Pencil, Plus, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/promotions/")({
  head: () => ({ meta: [{ title: "Promotions — EdgeCart" }] }),
  component: PromotionsPage,
});

function PromotionsPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
  const codeId = useId();
  const percentId = useId();
  const campaignNameId = useId();
  const enabled = Boolean(currentStoreId && api);
  const {
    data: promotionData,
    error: promotionError,
    refetch: mutatePromotions,
  } = useQuery<PromotionDTO[]>({
    queryKey: ["admin-promotions", currentStoreId ?? "none"],
    queryFn: () => api!.promotions.list(),
    enabled,
  });
  const {
    data: campaignData,
    error: campaignError,
    refetch: mutateCampaigns,
  } = useQuery<CampaignDTO[]>({
    queryKey: ["admin-campaigns", currentStoreId ?? "none"],
    queryFn: () => api!.campaigns.list(),
    enabled,
  });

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
      if (!api) throw new Error("Select a store first.");
      await api.promotions.create({
        code: code.trim().toUpperCase(),
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value,
        },
      });
      setCode("");
      await mutatePromotions();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removePromotion(id: string) {
    const confirmed = await confirm({
      title: "Delete this promotion?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    setError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.promotions.delete(id);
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
      if (!api) throw new Error("Select a store first.");
      await api.campaigns.create({ name: campaignName.trim() });
      setCampaignName("");
      await mutateCampaigns();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function removeCampaign(id: string) {
    const confirmed = await confirm({
      title: "Delete this campaign?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    setError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.campaigns.delete(id);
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
        <Alert variant="destructive">
          <AlertDescription>
            {error ?? adminErrorMessage(promotionError ?? campaignError)}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <section className="xl:col-span-2">
          <Card className="h-full">
            <CardHeader className="flex flex-row items-center gap-2">
              <BadgePercent className="h-4 w-4" />
              <CardTitle>
                <h2 className="text-base font-semibold">Promotions</h2>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <form
                onSubmit={addPromotion}
                className="flex flex-wrap items-end gap-2 border-b pb-4"
              >
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={codeId} className="text-muted-foreground">
                    Code
                  </Label>
                  <Input
                    id={codeId}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    required
                    placeholder="SAVE10"
                    className="w-36 uppercase"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={percentId} className="text-muted-foreground">
                    Order discount %
                  </Label>
                  <Input
                    id={percentId}
                    value={percent}
                    onChange={(event) => setPercent(event.target.value)}
                    inputMode="decimal"
                    className="w-24"
                  />
                </div>
                <Button type="submit" variant="outline">
                  <Plus className="h-4 w-4" /> Add
                </Button>
              </form>

              {!promotionData ? (
                <div className="h-32 animate-pulse rounded-md bg-muted" />
              ) : promotionData.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No promotions yet.
                </p>
              ) : (
                <div className="overflow-hidden rounded-md border">
                  <Table>
                    <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <TableRow>
                        <TableHead className="px-3 py-2">Code</TableHead>
                        <TableHead className="px-3 py-2">Type</TableHead>
                        <TableHead className="px-3 py-2">Status</TableHead>
                        <TableHead className="px-3 py-2">Used</TableHead>
                        <TableHead className="px-3 py-2" />
                      </TableRow>
                    </TableHeader>
                    <TableBody className="divide-y">
                      {promotionData.map((promotion) => (
                        <TableRow key={promotion.id}>
                          <TableCell className="px-3 py-2 font-medium">
                            {promotion.code ??
                              (promotion.isAutomatic
                                ? "Automatic"
                                : "No code")}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-muted-foreground">
                            {promotion.type}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-muted-foreground">
                            {promotion.status}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-muted-foreground">
                            {promotion.used}
                            {promotion.limit ? ` / ${promotion.limit}` : ""}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-right">
                            <span className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                onClick={() => setEditingPromotion(promotion)}
                                className="text-muted-foreground hover:text-foreground"
                                aria-label="Edit promotion"
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                onClick={() =>
                                  void removePromotion(promotion.id)
                                }
                                className="text-muted-foreground hover:text-destructive"
                                aria-label="Delete promotion"
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        <section>
          <Card className="h-full">
            <CardHeader className="flex flex-row items-center gap-2">
              <Megaphone className="h-4 w-4" />
              <CardTitle>
                <h2 className="text-base font-semibold">Campaigns</h2>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={addCampaign} className="flex items-end gap-2">
                <div className="flex flex-1 flex-col gap-1.5">
                  <Label
                    htmlFor={campaignNameId}
                    className="text-muted-foreground"
                  >
                    Name
                  </Label>
                  <Input
                    id={campaignNameId}
                    value={campaignName}
                    onChange={(event) => setCampaignName(event.target.value)}
                    required
                  />
                </div>
                <Button type="submit" variant="outline">
                  <Plus className="h-4 w-4" /> Add
                </Button>
              </form>
              <div className="divide-y rounded-md border">
                {(campaignData ?? []).length === 0 ? (
                  <p className="p-4 text-sm text-muted-foreground">
                    No campaigns yet.
                  </p>
                ) : (
                  (campaignData ?? []).map((campaign) => (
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
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setEditingCampaign(campaign)}
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`Edit ${campaign.name}`}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => void removeCampaign(campaign.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${campaign.name}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </section>
      </div>

      {editingPromotion && api ? (
        <PromotionEditDialog
          promotion={editingPromotion}
          campaigns={campaignData ?? []}
          onClose={() => setEditingPromotion(null)}
          onSaved={mutatePromotions}
        />
      ) : null}

      {editingCampaign && api ? (
        <CampaignEditDialog
          campaign={editingCampaign}
          onClose={() => setEditingCampaign(null)}
          onSaved={mutateCampaigns}
        />
      ) : null}
    </div>
  );
}
