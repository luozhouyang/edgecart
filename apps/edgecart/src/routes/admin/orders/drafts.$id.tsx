import { LoadMoreButton } from "@/components/admin/load-more-button";
import { AddressForm } from "@/components/admin/orders/address-form";
import { ConvertDraftDialog } from "@/components/admin/orders/convert-draft-dialog";
import { DraftLineRow } from "@/components/admin/orders/draft-line-row";
import { TotalsPanel } from "@/components/admin/orders/totals-panel";
import { VariantPicker } from "@/components/admin/orders/variant-picker";
import { useConfirm } from "@/components/common/confirm-dialog";
import { SelectField } from "@/components/common/select-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useLoadMoreList } from "@/hooks/use-load-more-list";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage, AdminApiError } from "@/lib/admin/api";
import { formatMoney, majorToMinor } from "@/lib/storefront/money";
import type {
  CartAddressRequest,
  CustomerDTO,
  DraftOrderDTO,
  RegionDTO,
  SalesChannelDTO,
  ShippingMethodRequest,
  ShippingOptionDTO,
} from "@edgecart/contract";
import {
  createFileRoute,
  Link,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

export const Route = createFileRoute("/admin/orders/drafts/$id")({
  head: () => ({ meta: [{ title: "Draft order — EdgeCart" }] }),
  component: DraftOrderPage,
});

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
  const { id } = useParams({ strict: false }) as { id: string };
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const draftKey = [
    "admin-draft-order",
    currentStoreId ?? "none",
    id,
  ] as const;

  const {
    data: draft,
    error,
    isLoading,
    refetch: refetchDraft,
  } = useQuery<DraftOrderDTO>({
    queryKey: draftKey,
    queryFn: () => api!.orders.drafts.get(id),
    enabled: Boolean(api && currentStoreId),
  });

  const regionList = useLoadMoreList<RegionDTO>({
    key: currentStoreId ? ["admin-draft-regions", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.regions.list({ limit, offset });
      return { items: body.regions, count: body.count };
    },
  });
  const channelList = useLoadMoreList<SalesChannelDTO>({
    key: currentStoreId ? ["admin-draft-channels", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.salesChannels.list({ limit, offset });
      return { items: body.salesChannels, count: body.count };
    },
  });
  const customerList = useLoadMoreList<CustomerDTO>({
    key: currentStoreId ? ["admin-draft-customers", currentStoreId] : null,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.customers.list({
        limit,
        offset,
        fields: "id,email,firstName,lastName",
      });
      return { items: body.customers, count: body.count };
    },
  });
  const shippingList = useLoadMoreList<ShippingOptionDTO>({
    key: currentStoreId
      ? ["admin-draft-shipping-options", currentStoreId]
      : null,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.shippingOptions.list({ limit, offset });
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
    return <Skeleton className="m-8 h-64" />;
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
  const selectedShippingOptionId =
    cart.shippingMethods.length === 1
      ? (cart.shippingMethods[0]?.shippingOptionId ?? "")
      : "";
  const customerDefaultLabel = customerLoading
    ? "Loading customers…"
    : customerError
      ? "Customer list unavailable"
      : "No linked customer";
  const regionDefaultLabel = regionLoading
    ? "Loading regions…"
    : regionError
      ? "Regions unavailable"
      : "No region";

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
      queryClient.setQueryData(draftKey, updated);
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
      await refetchDraft();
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
   * Adding and removing are separate requests. Update the query cache after
   * every response so a failed removal cannot leave the page showing the
   * pre-add cart (and a retry adding a third method). On failure, refetch the
   * real cart.
   */
  async function replaceShipping(input: ShippingMethodRequest) {
    const existingIds = cart.shippingMethods.map((method) => method.id);
    setBusy("shipping");
    setErrorMessage(null);
    try {
      let updated = await drafts.addShippingMethod(id, input);
      queryClient.setQueryData(draftKey, updated);
      for (const methodId of existingIds) {
        updated = await drafts.removeShippingMethod(id, methodId);
        queryClient.setQueryData(draftKey, updated);
      }
    } catch (cause) {
      fail(cause);
      try {
        await refetchDraft();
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
    const shouldDelete = await confirm({
      title: "Delete this empty draft?",
      description: "This cannot be undone.",
      confirmLabel: "Delete draft",
      destructive: true,
    });
    if (!shouldDelete) {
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
          <Button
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
          >
            Convert to order
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => void deleteDraft()}
            disabled={!canDelete || busy !== null}
            title={
              canDelete
                ? undefined
                : "Remove every item before deleting a draft."
            }
          >
            <Trash2 className="h-4 w-4" />
            Delete draft
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="outline" className="px-2.5">
          Draft order
        </Badge>
        <Badge variant="outline" className="px-2.5">
          Currency: {currencyCode.toUpperCase()}
        </Badge>
        <Badge variant="outline" className="px-2.5">
          Region: {regionLabel}
        </Badge>
        <Badge variant="outline" className="px-2.5">
          Channel: {channelLabel}
        </Badge>
      </div>
      <LoadMoreButton
        count={channelList.count}
        loaded={channelList.items.length}
        loading={channelList.isLoadingMore}
        onLoadMore={channelList.loadMore}
        label="sales channels"
      />

      {auxiliaryErrors.length > 0 && (
        <Alert className="border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200">
          <AlertDescription className="text-amber-900 dark:text-amber-200">
            {auxiliaryErrors.join(" · ")}
          </AlertDescription>
        </Alert>
      )}

      {errorMessage && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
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
              <Table className="text-sm">
                <TableHeader className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <TableRow>
                    <TableHead className="px-4 py-2 text-muted-foreground">
                      Item
                    </TableHead>
                    <TableHead className="px-4 py-2 text-right text-muted-foreground">
                      Unit
                    </TableHead>
                    <TableHead className="px-4 py-2 text-right text-muted-foreground">
                      Qty
                    </TableHead>
                    <TableHead className="px-4 py-2 text-right text-muted-foreground">
                      Total
                    </TableHead>
                    <TableHead className="px-4 py-2" />
                  </TableRow>
                </TableHeader>
                <TableBody>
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
                </TableBody>
              </Table>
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
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void removeShippingMethod(method.id)}
                      disabled={busy !== null}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      Remove
                    </Button>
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
                <RadioGroup
                  value={selectedShippingOptionId}
                  onValueChange={(next) => {
                    if (typeof next === "string" && next) {
                      void setShippingOption(next);
                    }
                  }}
                  className="space-y-2"
                >
                  {shippingOptions.map((option) => {
                    const amount = shippingOptionAmount(option, currencyCode);
                    const unavailable = amount === null;
                    const selected = selectedShippingOptionId === option.id;
                    const radioId = `draft-shipping-${option.id}`;
                    return (
                      <Label
                        key={option.id}
                        htmlFor={radioId}
                        className={`flex items-center justify-between rounded-md border p-2.5 text-sm font-normal ${unavailable ? "opacity-60" : "cursor-pointer"} ${selected ? "border-foreground" : ""}`}
                      >
                        <span className="flex items-center gap-2">
                          <RadioGroupItem
                            id={radioId}
                            value={option.id}
                            disabled={busy !== null || unavailable}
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
                      </Label>
                    );
                  })}
                </RadioGroup>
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
              <div className="flex flex-1 flex-col gap-1 text-sm">
                <Label
                  htmlFor="draft-custom-shipping-name"
                  className="font-normal text-muted-foreground"
                >
                  Custom name
                </Label>
                <Input
                  id="draft-custom-shipping-name"
                  value={customShippingName}
                  onChange={(event) =>
                    setCustomShippingName(event.target.value)
                  }
                  placeholder="Custom shipping"
                  className="min-w-44"
                />
              </div>
              <div className="flex flex-col gap-1 text-sm">
                <Label
                  htmlFor="draft-custom-shipping-amount"
                  className="font-normal text-muted-foreground"
                >
                  Amount
                </Label>
                <Input
                  id="draft-custom-shipping-amount"
                  value={customShippingAmount}
                  onChange={(event) =>
                    setCustomShippingAmount(event.target.value)
                  }
                  inputMode="decimal"
                  className="w-28"
                />
              </div>
              <Button type="submit" variant="outline" disabled={busy !== null}>
                Set custom
              </Button>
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
            <div className="flex flex-col gap-1 text-sm">
              <Label
                htmlFor="draft-customer-email"
                className="font-normal text-muted-foreground"
              >
                Email
              </Label>
              <Input
                id="draft-customer-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={320}
              />
            </div>
            <div className="flex flex-col gap-1 text-sm">
              <div className="flex flex-col gap-1">
                <Label
                  htmlFor="draft-customer-record"
                  className="font-normal text-muted-foreground"
                >
                  Customer record
                </Label>
                <SelectField
                  id="draft-customer-record"
                  value={customerId}
                  onValueChange={setCustomerId}
                  options={[
                    { value: "", label: customerDefaultLabel },
                    ...customers.map((customer) => ({
                      value: customer.id,
                      label:
                        customer.email ??
                        ([customer.firstName, customer.lastName]
                          .filter(Boolean)
                          .join(" ")
                          .trim() ||
                          customer.id),
                    })),
                  ]}
                  placeholder={customerDefaultLabel}
                />
              </div>
              <LoadMoreButton
                count={customerList.count}
                loaded={customerList.items.length}
                loading={customerList.isLoadingMore}
                onLoadMore={customerList.loadMore}
                label="customers"
              />
            </div>
            <Button type="submit" variant="outline" disabled={busy !== null}>
              {busy === "customer" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Save customer
            </Button>
          </form>

          <div className="space-y-3 rounded-lg border p-4">
            <h2 className="text-sm font-semibold">Region</h2>
            <div className="flex flex-col gap-1 text-sm">
              <div className="flex flex-col gap-1">
                <Label
                  htmlFor="draft-region"
                  className="font-normal text-muted-foreground"
                >
                  Region
                </Label>
                <SelectField
                  id="draft-region"
                  value={regionId}
                  onValueChange={setRegionId}
                  options={[
                    { value: "", label: regionDefaultLabel },
                    ...regions.map((entry) => ({
                      value: entry.id,
                      label: `${entry.name} · ${entry.currencyCode.toUpperCase()}`,
                    })),
                  ]}
                  placeholder={regionDefaultLabel}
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
            <p className="text-xs text-muted-foreground">
              Currency is set by the region and is currently{" "}
              {currencyCode.toUpperCase()}. Changing currency is rejected once
              the draft has items.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => void saveRegion()}
              disabled={busy !== null}
            >
              Update region
            </Button>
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
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void removePromotion(promotion.id)}
                      disabled={busy !== null}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={applyPromotion} className="flex items-end gap-2">
              <div className="flex flex-1 flex-col gap-1 text-sm">
                <Label
                  htmlFor="draft-promotion-code"
                  className="font-normal text-muted-foreground"
                >
                  Discount code
                </Label>
                <Input
                  id="draft-promotion-code"
                  value={promotionCode}
                  onChange={(event) => setPromotionCode(event.target.value)}
                  maxLength={64}
                  className="uppercase"
                />
              </div>
              <Button
                type="submit"
                variant="outline"
                disabled={busy !== null || !promotionCode.trim()}
              >
                Apply
              </Button>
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

