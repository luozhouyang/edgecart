import { ListPagination } from "@/components/admin/list-pagination";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/common/select-field";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { FulfillmentSetDTO, ServiceZoneDTO, ShippingOptionDTO, TaxRateDTO, TaxRegionDTO } from "@edgecart/contract";
import { Plus, Trash2, Truck } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/fulfillment/")({
  head: () => ({ meta: [{ title: "Shipping & tax — EdgeCart" }] }),
  component: FulfillmentPage,
});

const OPTIONS_PAGE_SIZE = 100;

function FulfillmentPage() {
  const { currentStore, currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
  const enabled = Boolean(currentStoreId && api);
  const {
    data: setData,
    refetch: mutateSets,
    error: setsError,
  } = useQuery<FulfillmentSetDTO[]>({
    queryKey: ["admin-sets", currentStoreId ?? "none"],
    queryFn: () => api!.fulfillmentSets.list(),
    enabled,
  });
  const {
    data: zoneData,
    refetch: mutateZones,
    error: zonesError,
  } = useQuery<ServiceZoneDTO[]>({
    queryKey: ["admin-zones", currentStoreId ?? "none"],
    queryFn: () => api!.serviceZones.list(),
    enabled,
  });
  const [optionOffset, setOptionOffset] = useState(0);

  useEffect(() => {
    setOptionOffset(0);
  }, [currentStoreId]);

  const {
    data: optionData,
    refetch: mutateOptions,
    error: optionsError,
  } = useQuery({
    queryKey: ["admin-options", currentStoreId ?? "none", optionOffset],
    queryFn: () =>
      api!.shippingOptions.list({
        limit: OPTIONS_PAGE_SIZE,
        offset: optionOffset,
      }),
    enabled,
  });

  useEffect(() => {
    if (
      optionData &&
      optionOffset > 0 &&
      optionOffset >= optionData.count
    ) {
      setOptionOffset(
        Math.floor(
          Math.max(0, optionData.count - 1) / OPTIONS_PAGE_SIZE
        ) * OPTIONS_PAGE_SIZE
      );
    }
  }, [optionData, optionOffset]);
  const {
    data: taxRegionData,
    refetch: mutateTaxRegions,
    error: taxRegionsError,
  } = useQuery<TaxRegionDTO[]>({
    queryKey: ["admin-tax-regions", currentStoreId ?? "none"],
    queryFn: () => api!.taxRegions.list(),
    enabled,
  });
  const {
    data: taxRateData,
    refetch: mutateTaxRates,
    error: taxRatesError,
  } = useQuery<TaxRateDTO[]>({
    queryKey: ["admin-tax-rates", currentStoreId ?? "none"],
    queryFn: () => api!.taxRates.list(),
    enabled,
  });

  const [setName, setSetName] = useState("");
  const [zoneName, setZoneName] = useState("");
  const [zoneCountry, setZoneCountry] = useState("US");
  const [zoneSetId, setZoneSetId] = useState("");
  const [optionName, setOptionName] = useState("Standard shipping");
  const [optionAmount, setOptionAmount] = useState("0");
  const [optionCurrency, setOptionCurrency] = useState("usd");
  const [optionZoneId, setOptionZoneId] = useState("");
  const [taxCountry, setTaxCountry] = useState("US");
  const [taxRegionId, setTaxRegionId] = useState("");
  const [taxName, setTaxName] = useState("VAT");
  const [taxRate, setTaxRate] = useState("0");
  const [taxDefault, setTaxDefault] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // A shipping-option price in the wrong currency is silently invisible to the
  // storefront, so default to the store's configured default currency.
  const storeCurrency =
    currentStore?.supportedCurrencies?.find((entry) => entry.isDefault)
      ?.currencyCode ??
    currentStore?.supportedCurrencies?.[0]?.currencyCode ??
    null;

  useEffect(() => {
    if (storeCurrency) {
      setOptionCurrency(storeCurrency);
    }
  }, [storeCurrency]);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to configure shipping and tax.
      </div>
    );
  }

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function addSet(event: FormEvent) {
    event.preventDefault();
    if (!setName.trim()) return;
    await run(async () => {
      if (!api) throw new Error("Select a store first.");
      await api.fulfillmentSets.create({ name: setName.trim() });
      setSetName("");
      await mutateSets();
    });
  }

  async function addZone(event: FormEvent) {
    event.preventDefault();
    if (!zoneName.trim() || !zoneSetId) return;
    await run(async () => {
      if (!api) throw new Error("Select a store first.");
      await api.serviceZones.create({
        name: zoneName.trim(),
        fulfillmentSetId: zoneSetId,
        geoZones: [{ countryCode: zoneCountry.trim().toLowerCase() }],
      });
      setZoneName("");
      await mutateZones();
    });
  }

  async function addOption(event: FormEvent) {
    event.preventDefault();
    if (!optionName.trim() || !optionZoneId) return;
    const amount = Number(optionAmount);
    if (!Number.isInteger(amount) || amount < 0) {
      setError("Shipping price must be a non-negative integer in minor units.");
      return;
    }
    await run(async () => {
      if (!api) throw new Error("Select a store first.");
      await api.shippingOptions.create({
        name: optionName.trim(),
        serviceZoneId: optionZoneId,
        prices: [
          {
            currencyCode:
              optionCurrency.trim().toLowerCase() ||
              storeCurrency ||
              "usd",
            amount,
          },
        ],
      });
      await mutateOptions();
      if (optionOffset !== 0) {
        setOptionOffset(0);
      }
    });
  }

  async function removeOption(id: string) {
    const confirmed = await confirm({
      title: "Delete shipping option?",
      description: "Delete this shipping option?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    await run(async () => {
      if (!api) throw new Error("Select a store first.");
      await api.shippingOptions.delete(id);
      await mutateOptions();
    });
  }

  async function addTaxRegion(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      if (!api) throw new Error("Select a store first.");
      await api.taxRegions.create({
        countryCode: taxCountry.trim().toLowerCase(),
      });
      await mutateTaxRegions();
    });
  }

  async function addTaxRate(event: FormEvent) {
    event.preventDefault();
    const regionId = taxRegionId || taxRegionData?.[0]?.id;
    if (!regionId || !taxName.trim()) return;
    const rate = Number(taxRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      setError("Tax rate must be between 0 and 100.");
      return;
    }
    await run(async () => {
      if (!api) throw new Error("Select a store first.");
      await api.taxRates.create({
        taxRegionId: regionId,
        name: taxName.trim(),
        rate,
        isDefault: taxDefault,
      });
      await mutateTaxRates();
    });
  }

  async function removeTaxRate(id: string) {
    const confirmed = await confirm({
      title: "Delete tax rate?",
      description: "Delete this tax rate?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    await run(async () => {
      if (!api) throw new Error("Select a store first.");
      await api.taxRates.delete(id);
      await mutateTaxRates();
    });
  }

  const zones = zoneData ?? [];
  const sets = setData ?? [];
  const options = optionData?.shippingOptions ?? [];
  const taxRegions = taxRegionData ?? [];
  const taxRates = taxRateData ?? [];

  return (
    <div className="space-y-6 p-8">
      <SettingsBackLink />
      <div>
        <h1 className="text-2xl font-bold">Shipping &amp; tax</h1>
        <p className="text-sm text-muted-foreground">
          Fulfillment sets, service zones, shipping options and tax rates.
        </p>
      </div>

      {(error ||
        setsError ||
        zonesError ||
        optionsError ||
        taxRegionsError ||
        taxRatesError) && (
        <Alert variant="destructive">
          {error ??
            adminErrorMessage(
              setsError ??
                zonesError ??
                optionsError ??
                taxRegionsError ??
                taxRatesError
            )}
        </Alert>
      )}

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div className="flex items-center gap-2">
          <Truck className="h-4 w-4" />
          <h2 className="text-base font-semibold">Fulfillment</h2>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <form onSubmit={addSet} className="space-y-2">
            <h3 className="text-sm font-medium">Fulfillment set</h3>
            <Input
              value={setName}
              onChange={(event) => setSetName(event.target.value)}
              placeholder="General"
            />
            <Button type="submit" variant="outline">
              <Plus className="h-4 w-4" /> Add set
            </Button>
            <ul className="space-y-1 pt-2 text-sm text-muted-foreground">
              {sets.map((set) => (
                <li key={set.id}>{set.name}</li>
              ))}
            </ul>
          </form>

          <form onSubmit={addZone} className="space-y-2">
            <h3 className="text-sm font-medium">Service zone</h3>
            <SelectField
              value={zoneSetId}
              onValueChange={setZoneSetId}
              placeholder="Select fulfillment set"
              options={[
                { value: "", label: "Select fulfillment set" },
                ...sets.map((set) => ({ value: set.id, label: set.name })),
              ]}
            />
            <Input
              value={zoneName}
              onChange={(event) => setZoneName(event.target.value)}
              placeholder="Domestic"
            />
            <Input
              value={zoneCountry}
              onChange={(event) => setZoneCountry(event.target.value)}
              placeholder="US"
              className="uppercase"
            />
            <Button type="submit" variant="outline">
              <Plus className="h-4 w-4" /> Add zone
            </Button>
            <ul className="space-y-1 pt-2 text-sm text-muted-foreground">
              {zones.map((zone) => (
                <li key={zone.id}>{zone.name}</li>
              ))}
            </ul>
          </form>

          <form onSubmit={addOption} className="space-y-2">
            <h3 className="text-sm font-medium">Shipping option</h3>
            <SelectField
              value={optionZoneId}
              onValueChange={setOptionZoneId}
              placeholder="Select service zone"
              options={[
                { value: "", label: "Select service zone" },
                ...zones.map((zone) => ({ value: zone.id, label: zone.name })),
              ]}
            />
            <Input
              value={optionName}
              onChange={(event) => setOptionName(event.target.value)}
            />
            <div className="flex gap-2">
              <Input
                value={optionAmount}
                onChange={(event) => setOptionAmount(event.target.value)}
                inputMode="numeric"
                placeholder="0"
                className="w-24"
              />
              <Input
                value={optionCurrency}
                onChange={(event) => setOptionCurrency(event.target.value)}
                className="w-20"
              />
            </div>
            <Button type="submit" variant="outline">
              <Plus className="h-4 w-4" /> Add option
            </Button>
          </form>
        </div>

        <div className="divide-y rounded-md border">
          {options.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              No shipping options yet. The storefront cannot complete a
              shippable checkout without one.
            </p>
          ) : (
            options.map((option) => (
              <div
                key={option.id}
                className="flex items-center justify-between px-3 py-2 text-sm"
              >
                <span>
                  <span className="font-medium">{option.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {option.serviceZoneId ?? "no zone"}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void removeOption(option.id)}
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${option.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))
          )}
        </div>
        <ListPagination
          count={optionData?.count ?? 0}
          limit={OPTIONS_PAGE_SIZE}
          offset={optionOffset}
          onOffsetChange={setOptionOffset}
        />
      </section>

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <h2 className="text-base font-semibold">Tax</h2>
        <div className="grid gap-6 lg:grid-cols-2">
          <form onSubmit={addTaxRegion} className="space-y-2">
            <h3 className="text-sm font-medium">Tax region</h3>
            <Input
              value={taxCountry}
              onChange={(event) => setTaxCountry(event.target.value)}
              placeholder="US"
              className="uppercase"
            />
            <Button type="submit" variant="outline">
              <Plus className="h-4 w-4" /> Add region
            </Button>
            <ul className="space-y-1 pt-2 text-sm text-muted-foreground">
              {taxRegions.map((region) => (
                <li key={region.id}>
                  {region.countryCode}
                  {region.provinceCode ? ` / ${region.provinceCode}` : ""}
                </li>
              ))}
            </ul>
          </form>

          <form onSubmit={addTaxRate} className="space-y-2">
            <h3 className="text-sm font-medium">Tax rate</h3>
            <SelectField
              value={taxRegionId}
              onValueChange={setTaxRegionId}
              placeholder="First tax region"
              options={[
                { value: "", label: "First tax region" },
                ...taxRegions.map((region) => ({
                  value: region.id,
                  label: `${region.countryCode}${
                    region.provinceCode ? ` / ${region.provinceCode}` : ""
                  }`,
                })),
              ]}
            />
            <div className="flex gap-2">
              <Input
                value={taxName}
                onChange={(event) => setTaxName(event.target.value)}
                className="flex-1"
              />
              <Input
                value={taxRate}
                onChange={(event) => setTaxRate(event.target.value)}
                inputMode="decimal"
                className="w-20"
              />
            </div>
            <Label
              htmlFor="tax-rate-default"
              className="flex items-center gap-2 font-normal"
            >
              <Checkbox
                id="tax-rate-default"
                checked={taxDefault}
                onCheckedChange={(checked) => setTaxDefault(checked)}
              />
              Applies to every line by default
            </Label>
            <Button type="submit" variant="outline">
              <Plus className="h-4 w-4" /> Add rate
            </Button>
          </form>
        </div>

        <div className="divide-y rounded-md border">
          {taxRates.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No tax rates yet.</p>
          ) : (
            taxRates.map((rate) => (
              <div
                key={rate.id}
                className="flex items-center justify-between px-3 py-2 text-sm"
              >
                <span>
                  <span className="font-medium">{rate.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {rate.rate}%{rate.isDefault ? " · default" : ""}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void removeTaxRate(rate.id)}
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${rate.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
