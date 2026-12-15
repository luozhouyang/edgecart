import { LoadMoreButton } from "@/components/admin/load-more-button";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useLoadMoreList } from "@/hooks/use-load-more-list";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage, AdminApiError } from "@/lib/admin/api";
import { formatMoney, majorToMinor } from "@/lib/storefront/money";
import type {
  CartAddressRequest,
  CartLineItemDTO,
  CustomerDTO,
  DraftOrderDTO,
  OrderDTO,
  RegionDTO,
  SalesChannelDTO,
  ShippingMethodRequest,
  ShippingOptionDTO,
} from "@edgecart/contract";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Loader2, Trash2 } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import useSWR from "swr";
import { AddressForm } from "./-address-form";
import { TotalsPanel } from "./-totals-panel";
import { VariantPicker } from "./-variant-picker";

export const Route = createFileRoute("/admin/orders/drafts/$id")({
  head: () => ({ meta: [{ title: "Draft order — EdgeCart" }] }),
  component: DraftOrderPage,
});

interface RegionListResponse {
  regions: RegionDTO[];
  count: number;
  limit: number;
  offset: number;
}
interface SalesChannelListResponse {
  salesChannels: SalesChannelDTO[];
  count: number;
  limit: number;
  offset: number;
}
interface CustomerListResponse {
  customers: CustomerDTO[];
  count: number;
  limit: number;
  offset: number;
}
interface ShippingOptionListResponse {
  shippingOptions: ShippingOptionDTO[];
  count: number;
  limit: number;
  offset: number;
}

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function shippingOptionAmount(
  option: ShippingOptionDTO,
  currencyCode: string
): number | null {
  return (
    option.calculatedPrice?.calculatedAmount ??
    option.prices.find(
      (price) =>
        price.currencyCode.toUpperCase() === currencyCode.toUpperCase()
    )?.amount ??
    null
  );
}

function DraftOrderPage() {
  const { id } = Route.useParams();
  const { currentStoreId } = useCurrentStore();
  const { api, request } = useAdminRequest();
  const navigate = useNavigate();

  const {
    data: draft,
    error,
    isLoading,
    mutate,
  } = useSWR<DraftOrderDTO>(
    api && currentStoreId ? ["admin-draft-order", currentStoreId, id] : null,
    () => api!.orders.drafts.get(id),
    { revalidateOnFocus: false }
  );

  const regionList = useLoadMoreList<RegionDTO>({
    key: currentStoreId ? ["admin-draft-regions", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<RegionListResponse>(
        `/regions?limit=${limit}&offset=${offset}`
      );
      return { items: body.regions, count: body.count };
    },
  });
  const channelList = useLoadMoreList<SalesChannelDTO>({
    key: currentStoreId ? ["admin-draft-channels", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<SalesChannelListResponse>(
        `/sales-channels?limit=${limit}&offset=${offset}`
      );
      return { items: body.salesChannels, count: body.count };
    },
  });
  const customerList = useLoadMoreList<CustomerDTO>({
    key: currentStoreId ? ["admin-draft-customers", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<CustomerListResponse>(
        `/customers?limit=${limit}&offset=${offset}&fields=id,email,firstName,lastName`
      );
      return { items: body.customers, count: body.count };
    },
  });
  const shippingList = useLoadMoreList<ShippingOptionDTO>({
    key: currentStoreId
      ? ["admin-draft-shipping-options", currentStoreId]
      : null,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<ShippingOptionListResponse>(
        `/shipping-options?limit=${limit}&offset=${offset}`
      );
      return { items: body.shippingOptions, count: body.count };
    },
  });
  const regionError = regionList.error;
  const regionLoading = regionList.isLoading;
  const channelError = channelList.error;
  const channelLoading = channelList.isLoading;
  const customerError = customerList.error;
  const customerLoading = customerList.isLoading;
  const shippingError = shippingList.error;
  const shippingLoading = shippingList.isLoading;

  const [busy, setBusy] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [regionId, setRegionId] = useState("");
  const [promotionCode, setPromotionCode] = useState("");
  const [customShippingName, setCustomShippingName] = useState("");
  const [customShippingAmount, setCustomShippingAmount] = useState("0");
  const [converting, setConverting] = useState(false);

  useEffect(() => {
    if (!draft) return;
    setEmail(draft.cart.email ?? "");
    setCustomerId(draft.cart.customerId ?? "");
    setRegionId(draft.cart.regionId ?? "");
  }, [draft?.cart.email, draft?.cart.customerId, draft?.cart.regionId]);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to edit its draft orders.
      </div>
    );
  }

  if (isLoading || (!draft && !error)) {
    return <div className="m-8 h-64 animate-pulse rounded-lg bg-muted" />;
  }

  if (error || !draft || !api) {
    const notFound = error instanceof AdminApiError && error.status === 404;
    return (
      <div className="m-8 space-y-3">
        <p className="text-sm text-destructive">
          {notFound
            ? "This draft is no longer available. It may have been converted or deleted."
            : error
              ? adminErrorMessage(error)
              : "Draft order not found."}
        </p>
        <Link
          to="/admin/orders"
          search={{ view: "drafts" }}
          className="text-sm underline underline-offset-4"
        >
          Back to drafts
        </Link>
      </div>
    );
  }

  const drafts = api.orders.drafts;
  const cart = draft.cart;
  const currencyCode = cart.currencyCode;
  const regions = regionList.items;
  const channels = channelList.items;
  const customers = customerList.items;
  const shippingOptions = shippingList.items;
  const region = regions.find((entry) => entry.id === cart.regionId);
  const channel = channels.find((entry) => entry.id === cart.salesChannelId);
  const regionLabel = regionLoading
    ? "Loading…"
    : regionError
      ? "Unavailable"
      : (region?.name ?? "None");
  const channelLabel = channelLoading
    ? "Loading…"
    : channelError
      ? "Unavailable"
      : (channel?.name ?? "None");
  const auxiliaryErrors = [
    regionError ? `Regions: ${adminErrorMessage(regionError)}` : null,
    channelError ? `Sales channels: ${adminErrorMessage(channelError)}` : null,
    customerError
      ? `Customers: ${adminErrorMessage(customerError)}`
      : null,
  ].filter((entry): entry is string => entry !== null);
  const requiresShipping = cart.items.some(
    (item) => item.requiresShipping && !item.isGiftcard
  );
  const canConvert =
    cart.items.length > 0 &&
    (!requiresShipping || cart.shippingMethods.length > 0);
  const canDelete = cart.items.length === 0;

  function fail(cause: unknown) {
    setErrorMessage(adminErrorMessage(cause));
  }

  async function runDraft(
    key: string,
    action: () => Promise<DraftOrderDTO>
  ): Promise<DraftOrderDTO | null> {
    setBusy(key);
    setErrorMessage(null);
    try {
      const updated = await action();
      await mutate(updated, { revalidate: false });
      return updated;
    } catch (cause) {
      fail(cause);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function runRefresh(
    key: string,
    action: () => Promise<unknown>
  ): Promise<void> {
    setBusy(key);
    setErrorMessage(null);
    try {
      await action();
      await mutate();
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(null);
    }
  }

  async function saveCustomer(event: FormEvent) {
    event.preventDefault();
    await runDraft("customer", () =>
      drafts.setCustomer(id, {
        customerId: customerId || null,
        email: email.trim() || null,
      })
    );
  }

  async function saveRegion() {
    await runDraft("region", () =>
      drafts.setRegion(id, { regionId: regionId || null })
    );
  }

  /**
   * Adding and removing are separate requests. Mutate after every response so
   * a failed removal cannot leave SWR showing the pre-add cart (and a retry
   * adding a third method). On failure, refetch the real cart.
   */
  async function replaceShipping(input: ShippingMethodRequest) {
    const existingIds = cart.shippingMethods.map((method) => method.id);
    setBusy("shipping");
    setErrorMessage(null);
    try {
      let updated = await drafts.addShippingMethod(id, input);
      await mutate(updated, { revalidate: false });
      for (const methodId of existingIds) {
        updated = await drafts.removeShippingMethod(id, methodId);
        await mutate(updated, { revalidate: false });
      }
    } catch (cause) {
      fail(cause);
      try {
        await mutate();
      } catch {
        // The mutation error is already visible; keep the original message.
      }
    } finally {
      setBusy(null);
    }
  }

  async function setShippingOption(optionId: string) {
    await replaceShipping({ shippingOptionId: optionId });
  }

  async function setCustomShipping(event: FormEvent) {
    event.preventDefault();
    const amount = majorToMinor(customShippingAmount, currencyCode);
    if (!Number.isFinite(amount) || amount < 0) {
      setErrorMessage("Enter a valid shipping amount.");
      return;
    }
    await replaceShipping({
      name: customShippingName.trim() || "Custom shipping",
      amount,
    });
  }

  async function removeShippingMethod(methodId: string) {
    await runDraft("shipping", () =>
      drafts.removeShippingMethod(id, methodId)
    );
  }

  async function applyPromotion(event: FormEvent) {
    event.preventDefault();
    if (!promotionCode.trim()) return;
    const updated = await runDraft("promotion", () =>
      drafts.applyPromotion(id, { code: promotionCode.trim() })
    );
    if (updated) {
      setPromotionCode("");
    }
  }

  async function removePromotion(promotionId: string) {
    await runDraft("promotion", () =>
      drafts.removePromotion(id, promotionId)
    );
  }

  async function saveAddress(
    kind: "shippingAddress" | "billingAddress",
    address: CartAddressRequest
  ) {
    await runDraft("address", () => drafts.update(id, { [kind]: address }));
  }

  async function deleteDraft() {
    if (!canDelete) return;
    if (!window.confirm("Delete this empty draft? This cannot be undone.")) {
      return;
    }
    setBusy("delete");
    setErrorMessage(null);
    try {
      await drafts.delete(id);
      await navigate({ to: "/admin/orders", search: { view: "drafts" } });
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6 p-8">
      <Link
        to="/admin/orders"
        search={{ view: "drafts" }}
        className="text-sm text-muted-foreground hover:text-foreground"
      >
        ← Drafts
      </Link>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Draft #{draft.order.displayId}</h1>
          <p className="text-sm text-muted-foreground">
            {new Date(draft.order.createdAt).toLocaleString()} ·{" "}
            {cart.email ?? "No customer email"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setConverting(true)}
            disabled={!canConvert || busy !== null}
            title={
              canConvert
                ? undefined
                : cart.items.length === 0
                  ? "Add at least one item before converting."
                  : "Choose a shipping method before converting."
            }
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-40"
          >
            Convert to order
          </button>
          <button
            type="button"
            onClick={() => void deleteDraft()}
            disabled={!canDelete || busy !== null}
            title={
              canDelete
                ? undefined
                : "Remove every item before deleting a draft."
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 px-3 py-1.5 text-sm text-destructive disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" />
            Delete draft
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <span className="rounded-full border px-2.5 py-1">Draft order</span>
        <span className="rounded-full border px-2.5 py-1">
          Currency: {currencyCode.toUpperCase()}
        </span>
        <span className="rounded-full border px-2.5 py-1">
          Region: {regionLabel}
        </span>
        <span className="rounded-full border px-2.5 py-1">
          Channel: {channelLabel}
        </span>
      </div>
      <LoadMoreButton
        count={channelList.count}
        loaded={channelList.items.length}
        loading={channelList.isLoadingMore}
        onLoadMore={channelList.loadMore}
        label="sales channels"
      />

      {auxiliaryErrors.length > 0 && (
        <div className="rounded-lg border border-amber-600/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          {auxiliaryErrors.join(" · ")}
        </div>
      )}

      {errorMessage && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {errorMessage}
        </div>
      )}

      {!canConvert && (
        <p className="text-sm text-muted-foreground">
          {cart.items.length === 0
            ? "Add at least one item to convert this draft."
            : shippingLoading
              ? "Loading shipping options before conversion can be enabled…"
              : shippingError
                ? `Shipping options could not be loaded: ${adminErrorMessage(shippingError)}`
                : "Choose a shipping method; at least one line requires shipping."}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
        <section className="space-y-4">
          <div className="overflow-hidden rounded-lg border">
            <h2 className="border-b bg-muted/40 px-4 py-2.5 text-sm font-semibold">
              Items
            </h2>
            {cart.items.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">
                This draft has no items yet.
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2">Item</th>
                    <th className="px-4 py-2 text-right">Unit</th>
                    <th className="px-4 py-2 text-right">Qty</th>
                    <th className="px-4 py-2 text-right">Total</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {cart.items.map((item) => (
                    <DraftLineRow
                      key={item.id}
                      item={item}
                      currencyCode={currencyCode}
                      busy={busy !== null}
                      onQuantity={(quantity) =>
                        runDraft("line", () =>
                          drafts.updateItem(id, item.id, { quantity })
                        )
                      }
                      onRemove={() =>
                        runRefresh("line", () =>
                          drafts.removeItem(id, item.id)
                        )
                      }
                    />
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <VariantPicker
            currencyCode={currencyCode}
            disabled={busy !== null}
            onAdd={async (variantId) => {
              const updated = await runDraft("line", () =>
                drafts.addItem(id, { variantId, quantity: 1 })
              );
              if (!updated) {
                throw new Error("Could not add the item.");
              }
            }}
          />

          <div className="rounded-lg border p-4">
            <h2 className="mb-3 text-sm font-semibold">Shipping method</h2>
            {cart.shippingMethods.length > 0 && (
              <ul className="mb-3 space-y-1.5 text-sm">
                {cart.shippingMethods.map((method) => (
                  <li
                    key={method.id}
                    className="flex items-center justify-between gap-3"
                  >
                    <span>
                      {method.name}{" "}
                      <span className="text-muted-foreground">
                        {formatMoney(method.total, currencyCode)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void removeShippingMethod(method.id)}
                      disabled={busy !== null}
                      className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {shippingLoading ? (
              <p className="text-sm text-muted-foreground">
                Loading shipping options…
              </p>
            ) : shippingError ? (
              <p className="text-sm text-destructive">
                Shipping options could not be loaded:{" "}
                {adminErrorMessage(shippingError)}
              </p>
            ) : shippingOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No shipping options are configured.
              </p>
            ) : (
              <>
                <ul className="space-y-2">
                  {shippingOptions.map((option) => {
                    const amount = shippingOptionAmount(option, currencyCode);
                    const unavailable = amount === null;
                    const selected =
                      cart.shippingMethods.length === 1 &&
                      cart.shippingMethods[0]?.shippingOptionId === option.id;
                    return (
                      <li key={option.id}>
                        <label className={`flex items-center justify-between rounded-md border p-2.5 text-sm has-[:checked]:border-foreground ${unavailable ? "opacity-60" : "cursor-pointer"}`}>
                          <span className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="draft-shipping-option"
                              checked={selected}
                              disabled={busy !== null || unavailable}
                              onChange={() => void setShippingOption(option.id)}
                            />
                            {option.name}
                          </span>
                          <span className="font-medium">
                            {unavailable
                              ? "Unavailable"
                              : amount === 0
                                ? "Free"
                                : formatMoney(amount, currencyCode)}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <LoadMoreButton
                  className="mt-2"
                  count={shippingList.count}
                  loaded={shippingOptions.length}
                  loading={shippingList.isLoadingMore}
                  onLoadMore={shippingList.loadMore}
                  label="shipping options"
                />
              </>
            )}

            <form
              onSubmit={setCustomShipping}
              className="mt-3 flex flex-wrap items-end gap-2 border-t pt-3"
            >
              <label className="flex flex-1 flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Custom name</span>
                <input
                  value={customShippingName}
                  onChange={(event) =>
                    setCustomShippingName(event.target.value)
                  }
                  placeholder="Custom shipping"
                  className="h-8 min-w-44 rounded-md border bg-transparent px-2"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Amount</span>
                <input
                  value={customShippingAmount}
                  onChange={(event) =>
                    setCustomShippingAmount(event.target.value)
                  }
                  inputMode="decimal"
                  className="h-8 w-28 rounded-md border bg-transparent px-2"
                />
              </label>
              <button
                type="submit"
                disabled={busy !== null}
                className="inline-flex h-8 items-center rounded-md border px-3 text-sm disabled:opacity-40"
              >
                Set custom
              </button>
            </form>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <AddressForm
              title="Shipping address"
              initial={cart.shippingAddress}
              busy={busy !== null}
              onSubmit={(address) => saveAddress("shippingAddress", address)}
            />
            <AddressForm
              title="Billing address"
              initial={cart.billingAddress}
              busy={busy !== null}
              onSubmit={(address) => saveAddress("billingAddress", address)}
            />
          </div>
        </section>

        <section className="space-y-4">
          <form onSubmit={saveCustomer} className="space-y-3 rounded-lg border p-4">
            <h2 className="text-sm font-semibold">Customer</h2>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Email</span>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={320}
                className="h-8 rounded-md border bg-transparent px-2"
              />
            </label>
            <div className="flex flex-col gap-1 text-sm">
              <label className="flex flex-col gap-1">
                <span className="text-muted-foreground">Customer record</span>
                <select
                  value={customerId}
                  onChange={(event) => setCustomerId(event.target.value)}
                  className="h-8 rounded-md border bg-transparent px-2"
                >
                  <option value="">
                    {customerLoading
                      ? "Loading customers…"
                      : customerError
                        ? "Customer list unavailable"
                        : "No linked customer"}
                  </option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.email ??
                        ([customer.firstName, customer.lastName]
                          .filter(Boolean)
                          .join(" ")
                          .trim() ||
                          customer.id)}
                    </option>
                  ))}
                </select>
              </label>
              <LoadMoreButton
                count={customerList.count}
                loaded={customerList.items.length}
                loading={customerList.isLoadingMore}
                onLoadMore={customerList.loadMore}
                label="customers"
              />
            </div>
            <button
              type="submit"
              disabled={busy !== null}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm disabled:opacity-40"
            >
              {busy === "customer" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Save customer
            </button>
          </form>

          <div className="space-y-3 rounded-lg border p-4">
            <h2 className="text-sm font-semibold">Region</h2>
            <div className="flex flex-col gap-1 text-sm">
              <label className="flex flex-col gap-1">
                <span className="text-muted-foreground">Region</span>
                <select
                  value={regionId}
                  onChange={(event) => setRegionId(event.target.value)}
                  className="h-8 rounded-md border bg-transparent px-2"
                >
                  <option value="">
                    {regionLoading
                      ? "Loading regions…"
                      : regionError
                        ? "Regions unavailable"
                        : "No region"}
                  </option>
                  {regions.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name} · {entry.currencyCode.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              <LoadMoreButton
                count={regionList.count}
                loaded={regionList.items.length}
                loading={regionList.isLoadingMore}
                onLoadMore={regionList.loadMore}
                label="regions"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Currency is set by the region and is currently{" "}
              {currencyCode.toUpperCase()}. Changing currency is rejected once
              the draft has items.
            </p>
            <button
              type="button"
              onClick={() => void saveRegion()}
              disabled={busy !== null}
              className="inline-flex h-8 items-center rounded-md border px-3 text-sm disabled:opacity-40"
            >
              Update region
            </button>
          </div>

          <TotalsPanel totals={cart} currencyCode={currencyCode} />

          <div className="space-y-3 rounded-lg border p-4">
            <h2 className="text-sm font-semibold">Promotions</h2>
            {cart.promotions.length > 0 && (
              <ul className="space-y-1.5 text-sm">
                {cart.promotions.map((promotion) => (
                  <li
                    key={promotion.id}
                    className="flex items-center justify-between gap-2"
                  >
                    <span>
                      {promotion.code ?? promotion.id}{" "}
                      <span className="text-muted-foreground">
                        −{formatMoney(promotion.amount, currencyCode)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void removePromotion(promotion.id)}
                      disabled={busy !== null}
                      className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={applyPromotion} className="flex items-end gap-2">
              <label className="flex flex-1 flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Discount code</span>
                <input
                  value={promotionCode}
                  onChange={(event) => setPromotionCode(event.target.value)}
                  maxLength={64}
                  className="h-8 rounded-md border bg-transparent px-2 uppercase"
                />
              </label>
              <button
                type="submit"
                disabled={busy !== null || !promotionCode.trim()}
                className="inline-flex h-8 items-center rounded-md border px-3 text-sm disabled:opacity-40"
              >
                Apply
              </button>
            </form>
          </div>
        </section>
      </div>

      {converting && (
        <ConvertDraftDialog
          draft={draft}
          onClose={() => setConverting(false)}
          onConvert={async (payment, noNotification, idempotencyKey) => {
            const order = await drafts.convert(id, {
              payment,
              noNotification,
              idempotencyKey,
            });
            await navigate({
              to: "/admin/orders/$id",
              params: { id: order.id },
            });
            return order;
          }}
        />
      )}
    </div>
  );
}

function DraftLineRow({
  item,
  currencyCode,
  busy,
  onQuantity,
  onRemove,
}: {
  item: CartLineItemDTO;
  currencyCode: string;
  busy: boolean;
  onQuantity: (quantity: number) => Promise<unknown>;
  onRemove: () => Promise<unknown>;
}) {
  const [quantity, setQuantity] = useState(String(item.quantity));

  useEffect(() => {
    setQuantity(String(item.quantity));
  }, [item.quantity]);

  const parsed = Number(quantity);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000;

  return (
    <tr>
      <td className="px-4 py-2.5">
        <span className="block">{item.title}</span>
        {item.variantTitle && (
          <span className="text-xs text-muted-foreground">
            {item.variantTitle}
          </span>
        )}
      </td>
      <td className="px-4 py-2.5 text-right">
        {formatMoney(item.unitPrice, currencyCode)}
      </td>
      <td className="px-4 py-2.5 text-right">
        <div className="flex items-center justify-end gap-1.5">
          <input
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            inputMode="numeric"
            disabled={busy}
            className="h-8 w-16 rounded-md border bg-transparent px-2 text-right text-sm disabled:opacity-40"
          />
          <button
            type="button"
            onClick={() => void onQuantity(parsed)}
            disabled={busy || !valid || parsed === item.quantity}
            className="rounded-md border px-2 py-1 text-xs disabled:opacity-40"
          >
            Update
          </button>
        </div>
      </td>
      <td className="px-4 py-2.5 text-right">
        {formatMoney(item.total, currencyCode)}
      </td>
      <td className="px-4 py-2.5 text-right">
        <button
          type="button"
          onClick={() => void onRemove()}
          disabled={busy}
          aria-label={`Remove ${item.title}`}
          className="text-muted-foreground hover:text-destructive disabled:opacity-40"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </td>
    </tr>
  );
}

function ConvertDraftDialog({
  draft,
  onClose,
  onConvert,
}: {
  draft: DraftOrderDTO;
  onClose: () => void;
  onConvert: (
    payment: "manual" | "pending",
    noNotification: boolean,
    idempotencyKey: string
  ) => Promise<OrderDTO>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [payment, setPayment] = useState<"manual" | "pending">("manual");
  const [noNotification, setNoNotification] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(newKey());
  const currencyCode = draft.cart.currencyCode;
  const zeroTotal = draft.cart.total === 0;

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

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!saving) {
      onClose();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onConvert(payment, noNotification, key.current);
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
            Convert draft
          </h2>
          <p className="text-sm text-muted-foreground">
            The hidden cart becomes an order and the draft flag is cleared.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <dl className="space-y-1.5 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Items</dt>
              <dd>{draft.cart.items.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Shipping</dt>
              <dd>
                {draft.cart.shippingMethods.map((method) => method.name).join(", ") ||
                  "None"}
              </dd>
            </div>
            <div className="flex justify-between border-t pt-2 font-semibold">
              <dt>Total</dt>
              <dd>{formatMoney(draft.cart.total, currencyCode)}</dd>
            </div>
          </dl>

          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">Payment</legend>
            <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
              <input
                type="radio"
                name="draft-payment"
                checked={payment === "manual"}
                onChange={() => setPayment("manual")}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium">Manual payment</span>
                <span className="block text-xs text-muted-foreground">
                  {zeroTotal
                    ? "The total is zero, so no money is collected; the order completes."
                    : "Records the full total as captured offline and completes the order."}
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
              <input
                type="radio"
                name="draft-payment"
                checked={payment === "pending"}
                onChange={() => setPayment("pending")}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium">Payment pending</span>
                <span className="block text-xs text-muted-foreground">
                  {zeroTotal
                    ? "No payment collection is created for a zero total; the order stays unpaid."
                    : "Creates a payment collection and leaves the order unpaid for a later payment."}
                </span>
              </span>
            </label>
          </fieldset>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={noNotification}
              onChange={(event) => setNoNotification(event.target.checked)}
            />
            Do not notify the customer
          </label>

          {error && (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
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
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-40"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Convert to order
          </button>
        </div>
      </form>
    </dialog>
  );
}
