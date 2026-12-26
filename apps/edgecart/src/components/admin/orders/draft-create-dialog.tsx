import { LoadMoreButton } from "@/components/admin/load-more-button";
import { SelectField } from "@/components/common/select-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { useAdminApi } from "@/hooks/use-admin-api";
import { useLoadMoreList } from "@/hooks/use-load-more-list";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  DraftOrderDTO,
  RegionDTO,
  SalesChannelDTO,
} from "@edgecart/contract";
import { Loader2 } from "lucide-react";
import { useId, useState, type CSSProperties, type FormEvent } from "react";

/**
 * Creates the draft order and its hidden cart, then navigates to the editor.
 * The caller owns navigation so this dialog only reports a successful DTO.
 */
export function DraftCreateDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (draft: DraftOrderDTO) => Promise<unknown> | void;
}) {
  const { currentStore, currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const idPrefix = useId();

  const regionList = useLoadMoreList<RegionDTO>({
    key: currentStoreId ? ["admin-draft-create-regions", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.regions.list({ limit, offset });
      return { items: body.regions, count: body.count };
    },
  });
  const channelList = useLoadMoreList<SalesChannelDTO>({
    key: currentStoreId ? ["admin-draft-create-channels", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.salesChannels.list({ limit, offset });
      return { items: body.salesChannels, count: body.count };
    },
  });
  const regionError = regionList.error;
  const channelError = channelList.error;

  const defaultCurrency =
    currentStore?.supportedCurrencies?.find((entry) => entry.isDefault)
      ?.currencyCode ??
    currentStore?.supportedCurrencies?.[0]?.currencyCode ??
    "usd";

  const [email, setEmail] = useState("");
  const [currencyCode, setCurrencyCode] = useState(defaultCurrency);
  const [salesChannelId, setSalesChannelId] = useState(
    currentStore?.defaultSalesChannelId ?? ""
  );
  const [regionId, setRegionId] = useState(
    currentStore?.defaultRegionId ?? ""
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const regions = regionList.items;
  const channels = channelList.items.filter(
    (channel) => !channel.isDisabled
  );
  const channelOptions = [
    { value: "", label: "Default channel" },
    ...channels.map((channel) => ({ value: channel.id, label: channel.name })),
  ];
  const regionOptions = [
    { value: "", label: "No region" },
    ...regions.map((region) => ({
      value: region.id,
      label: `${region.name} · ${region.currencyCode.toUpperCase()}`,
    })),
  ];

  function chooseRegion(nextRegionId: string) {
    setRegionId(nextRegionId);
    const region = regions.find((entry) => entry.id === nextRegionId);
    if (region) {
      setCurrencyCode(region.currencyCode);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !api) return;
    const code = currencyCode.trim().toLowerCase();
    if (!/^[a-z]{3}$/.test(code)) {
      setError("Currency must be a three-letter ISO code.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const draft = await api.orders.drafts.create({
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(salesChannelId ? { salesChannelId } : {}),
        ...(regionId ? { regionId } : {}),
        currencyCode: code,
      });
      await onCreated(draft);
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
        className="rounded-none"
        style={
          {
            "--drawer-content-width": "min(30rem, 100vw)",
          } as CSSProperties
        }
      >
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DrawerHeader className="space-y-1 border-b p-5">
            <DrawerTitle className="text-lg font-semibold">
              New draft order
            </DrawerTitle>
            <DrawerDescription>
              Drafts keep their own hidden cart until you convert them.
            </DrawerDescription>
          </DrawerHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <div className="flex flex-col gap-1 text-sm">
              <Label
                htmlFor={`${idPrefix}-email`}
                className="font-normal text-muted-foreground"
              >
                Customer email
              </Label>
              <Input
                id={`${idPrefix}-email`}
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={320}
                placeholder="buyer@example.com"
              />
            </div>

            <div className="flex flex-col gap-1 text-sm">
              <div className="flex flex-col gap-1">
                <Label
                  htmlFor={`${idPrefix}-channel`}
                  className="font-normal text-muted-foreground"
                >
                  Sales channel
                </Label>
                <SelectField
                  id={`${idPrefix}-channel`}
                  value={salesChannelId}
                  onValueChange={setSalesChannelId}
                  options={channelOptions}
                  placeholder="Default channel"
                />
              </div>
              <LoadMoreButton
                count={channelList.count}
                loaded={channelList.items.length}
                loading={channelList.isLoadingMore}
                onLoadMore={channelList.loadMore}
                label="sales channels"
              />
            </div>

            <div className="flex flex-col gap-1 text-sm">
              <div className="flex flex-col gap-1">
                <Label
                  htmlFor={`${idPrefix}-region`}
                  className="font-normal text-muted-foreground"
                >
                  Region
                </Label>
                <SelectField
                  id={`${idPrefix}-region`}
                  value={regionId}
                  onValueChange={chooseRegion}
                  options={regionOptions}
                  placeholder="No region"
                />
              </div>
              <LoadMoreButton
                count={regionList.count}
                loaded={regionList.items.length}
                loading={regionList.isLoadingMore}
                onLoadMore={regionList.loadMore}
                label="regions"
              />
            </div>

            <div className="flex flex-col gap-1 text-sm">
              <Label
                htmlFor={`${idPrefix}-currency`}
                className="font-normal text-muted-foreground"
              >
                Currency
              </Label>
              <Input
                id={`${idPrefix}-currency`}
                value={currencyCode}
                onChange={(event) => setCurrencyCode(event.target.value)}
                maxLength={3}
                className="w-28 uppercase"
              />
              <span className="text-xs text-muted-foreground">
                A region overrides this with its own currency.
              </span>
            </div>

            {(error || regionError || channelError) && (
              <Alert variant="destructive">
                <AlertDescription>
                  {error ?? adminErrorMessage(regionError ?? channelError)}
                </AlertDescription>
              </Alert>
            )}
          </div>

          <DrawerFooter className="flex-row items-center justify-end gap-2 border-t p-5">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !api}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create draft
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
