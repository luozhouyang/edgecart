import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  DraftOrderDTO,
  RegionDTO,
  SalesChannelDTO,
} from "@edgecart/contract";
import { Loader2 } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import useSWR from "swr";

interface RegionListResponse {
  regions: RegionDTO[];
}
interface SalesChannelListResponse {
  salesChannels: SalesChannelDTO[];
}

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
  const { api, request } = useAdminRequest();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const { data: regionData, error: regionError } =
    useSWR<RegionListResponse>(
      currentStoreId ? ["admin-draft-create-regions", currentStoreId] : null,
      () => request!<RegionListResponse>("/regions?limit=100"),
      { revalidateOnFocus: false }
    );
  const { data: channelData, error: channelError } =
    useSWR<SalesChannelListResponse>(
      currentStoreId ? ["admin-draft-create-channels", currentStoreId] : null,
      () => request!<SalesChannelListResponse>("/sales-channels?limit=100"),
      { revalidateOnFocus: false }
    );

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

  const regions = regionData?.regions ?? [];
  const channels = (channelData?.salesChannels ?? []).filter(
    (channel) => !channel.isDisabled
  );

  function chooseRegion(nextRegionId: string) {
    setRegionId(nextRegionId);
    const region = regions.find((entry) => entry.id === nextRegionId);
    if (region) {
      setCurrencyCode(region.currencyCode);
    }
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!saving) {
      onClose();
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
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current && !saving) {
          onClose();
        }
      }}
      className="m-0 ml-auto h-dvh w-[min(30rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            New draft order
          </h2>
          <p className="text-sm text-muted-foreground">
            Drafts keep their own hidden cart until you convert them.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Customer email</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              maxLength={320}
              placeholder="buyer@example.com"
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Sales channel</span>
            <select
              value={salesChannelId}
              onChange={(event) => setSalesChannelId(event.target.value)}
              className="h-8 rounded-md border bg-transparent px-2"
            >
              <option value="">Default channel</option>
              {channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  {channel.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Region</span>
            <select
              value={regionId}
              onChange={(event) => chooseRegion(event.target.value)}
              className="h-8 rounded-md border bg-transparent px-2"
            >
              <option value="">No region</option>
              {regions.map((region) => (
                <option key={region.id} value={region.id}>
                  {region.name} · {region.currencyCode.toUpperCase()}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Currency</span>
            <input
              value={currencyCode}
              onChange={(event) => setCurrencyCode(event.target.value)}
              maxLength={3}
              className="h-8 w-28 rounded-md border bg-transparent px-2 uppercase"
            />
            <span className="text-xs text-muted-foreground">
              A region overrides this with its own currency.
            </span>
          </label>

          {(error || regionError || channelError) && (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error ?? adminErrorMessage(regionError ?? channelError)}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t p-5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-md border px-3 py-1.5 text-sm disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !api}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-40"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Create draft
          </button>
        </div>
      </form>
    </dialog>
  );
}
