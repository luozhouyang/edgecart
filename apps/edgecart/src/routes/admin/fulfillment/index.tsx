import { ListPagination } from "@/components/admin/list-pagination";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { FulfillmentSetDTO, ServiceZoneDTO, ShippingOptionDTO, TaxRateDTO, TaxRegionDTO } from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Plus, Trash2, Truck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/fulfillment/")({
  head: () => ({ meta: [{ title: "Shipping & tax — EdgeCart" }] }),
  component: FulfillmentPage,
});

interface SetsResponse {
  fulfillmentSets: FulfillmentSetDTO[];
}
interface ZonesResponse {
  serviceZones: ServiceZoneDTO[];
}
const OPTIONS_PAGE_SIZE = 100;

interface OptionsResponse {
  shippingOptions: ShippingOptionDTO[];
  count: number;
  limit: number;
  offset: number;
}
interface TaxRegionsResponse {
  taxRegions: TaxRegionDTO[];
}
interface TaxRatesResponse {
  taxRates: TaxRateDTO[];
}

function FulfillmentPage() {
  const { currentStore, currentStoreId } = useCurrentStore();
  const { request } = useAdminRequest();
  const {
    data: setData,
    mutate: mutateSets,
    error: setsError,
  } = useSWR<SetsResponse>(
    currentStoreId ? ["admin-sets", currentStoreId] : null,
    () => request!<SetsResponse>("/fulfillment-sets"),
    { revalidateOnFocus: false }
  );
  const {
    data: zoneData,
    mutate: mutateZones,
    error: zonesError,
  } = useSWR<ZonesResponse>(
    currentStoreId ? ["admin-zones", currentStoreId] : null,
    () => request!<ZonesResponse>("/service-zones"),
    { revalidateOnFocus: false }
  );
  const [optionOffset, setOptionOffset] = useState(0);

  useEffect(() => {
    setOptionOffset(0);
  }, [currentStoreId]);

  const {
    data: optionData,
    mutate: mutateOptions,
    error: optionsError,
  } = useSWR<OptionsResponse>(
    currentStoreId ? ["admin-options", currentStoreId, optionOffset] : null,
    () =>
      request!<OptionsResponse>(
        `/shipping-options?limit=${OPTIONS_PAGE_SIZE}&offset=${optionOffset}`
      ),
    { revalidateOnFocus: false }
  );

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
    mutate: mutateTaxRegions,
    error: taxRegionsError,
  } = useSWR<TaxRegionsResponse>(
    currentStoreId ? ["admin-tax-regions", currentStoreId] : null,
    () => request!<TaxRegionsResponse>("/tax-regions"),
    { revalidateOnFocus: false }
  );
  const {
    data: taxRateData,
    mutate: mutateTaxRates,
    error: taxRatesError,
  } = useSWR<TaxRatesResponse>(
    currentStoreId ? ["admin-tax-rates", currentStoreId] : null,
    () => request!<TaxRatesResponse>("/tax-rates"),
    { revalidateOnFocus: false }
  );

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
      await request!("/fulfillment-sets", {
        body: { name: setName.trim() },
      });
      setSetName("");
      await mutateSets();
    });
  }

  async function addZone(event: FormEvent) {
    event.preventDefault();
    if (!zoneName.trim() || !zoneSetId) return;
    await run(async () => {
      await request!("/service-zones", {
        body: {
          name: zoneName.trim(),
          fulfillmentSetId: zoneSetId,
          geoZones: [{ countryCode: zoneCountry.trim().toLowerCase() }],
        },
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
      await request!("/shipping-options", {
        body: {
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
        },
      });
      await mutateOptions();
      if (optionOffset !== 0) {
        setOptionOffset(0);
      }
    });
  }

  async function removeOption(id: string) {
    if (!window.confirm("Delete this shipping option?")) return;
    await run(async () => {
      await request!(`/shipping-options/${id}`, { method: "DELETE" });
      await mutateOptions();
    });
  }

  async function addTaxRegion(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      await request!("/tax-regions", {
        body: { countryCode: taxCountry.trim().toLowerCase() },
      });
      await mutateTaxRegions();
    });
  }

  async function addTaxRate(event: FormEvent) {
    event.preventDefault();
    const regionId = taxRegionId || taxRegionData?.taxRegions[0]?.id;
    if (!regionId || !taxName.trim()) return;
    const rate = Number(taxRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      setError("Tax rate must be between 0 and 100.");
      return;
    }
    await run(async () => {
      await request!("/tax-rates", {
        body: {
          taxRegionId: regionId,
          name: taxName.trim(),
          rate,
          isDefault: taxDefault,
        },
      });
      await mutateTaxRates();
    });
  }

  async function removeTaxRate(id: string) {
    if (!window.confirm("Delete this tax rate?")) return;
    await run(async () => {
      await request!(`/tax-rates/${id}`, { method: "DELETE" });
      await mutateTaxRates();
    });
  }

  const zones = zoneData?.serviceZones ?? [];
  const sets = setData?.fulfillmentSets ?? [];
  const options = optionData?.shippingOptions ?? [];
  const taxRegions = taxRegionData?.taxRegions ?? [];
  const taxRates = taxRateData?.taxRates ?? [];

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
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ??
            adminErrorMessage(
              setsError ??
                zonesError ??
                optionsError ??
                taxRegionsError ??
                taxRatesError
            )}
        </div>
      )}

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div className="flex items-center gap-2">
          <Truck className="h-4 w-4" />
          <h2 className="text-base font-semibold">Fulfillment</h2>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <form onSubmit={addSet} className="space-y-2">
            <h3 className="text-sm font-medium">Fulfillment set</h3>
            <input
              value={setName}
              onChange={(event) => setSetName(event.target.value)}
              placeholder="General"
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            />
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add set
            </button>
            <ul className="space-y-1 pt-2 text-sm text-muted-foreground">
              {sets.map((set) => (
                <li key={set.id}>{set.name}</li>
              ))}
            </ul>
          </form>

          <form onSubmit={addZone} className="space-y-2">
            <h3 className="text-sm font-medium">Service zone</h3>
            <select
              value={zoneSetId}
              onChange={(event) => setZoneSetId(event.target.value)}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            >
              <option value="">Select fulfillment set</option>
              {sets.map((set) => (
                <option key={set.id} value={set.id}>
                  {set.name}
                </option>
              ))}
            </select>
            <input
              value={zoneName}
              onChange={(event) => setZoneName(event.target.value)}
              placeholder="Domestic"
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            />
            <input
              value={zoneCountry}
              onChange={(event) => setZoneCountry(event.target.value)}
              placeholder="US"
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm uppercase"
            />
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add zone
            </button>
            <ul className="space-y-1 pt-2 text-sm text-muted-foreground">
              {zones.map((zone) => (
                <li key={zone.id}>{zone.name}</li>
              ))}
            </ul>
          </form>

          <form onSubmit={addOption} className="space-y-2">
            <h3 className="text-sm font-medium">Shipping option</h3>
            <select
              value={optionZoneId}
              onChange={(event) => setOptionZoneId(event.target.value)}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            >
              <option value="">Select service zone</option>
              {zones.map((zone) => (
                <option key={zone.id} value={zone.id}>
                  {zone.name}
                </option>
              ))}
            </select>
            <input
              value={optionName}
              onChange={(event) => setOptionName(event.target.value)}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            />
            <div className="flex gap-2">
              <input
                value={optionAmount}
                onChange={(event) => setOptionAmount(event.target.value)}
                inputMode="numeric"
                placeholder="0"
                className="h-8 w-24 rounded-md border bg-transparent px-2 text-sm"
              />
              <input
                value={optionCurrency}
                onChange={(event) => setOptionCurrency(event.target.value)}
                className="h-8 w-20 rounded-md border bg-transparent px-2 text-sm"
              />
            </div>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add option
            </button>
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
                <button
                  type="button"
                  onClick={() => removeOption(option.id)}
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${option.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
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
            <input
              value={taxCountry}
              onChange={(event) => setTaxCountry(event.target.value)}
              placeholder="US"
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm uppercase"
            />
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add region
            </button>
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
            <select
              value={taxRegionId}
              onChange={(event) => setTaxRegionId(event.target.value)}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            >
              <option value="">First tax region</option>
              {taxRegions.map((region) => (
                <option key={region.id} value={region.id}>
                  {region.countryCode}
                  {region.provinceCode ? ` / ${region.provinceCode}` : ""}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <input
                value={taxName}
                onChange={(event) => setTaxName(event.target.value)}
                className="h-8 flex-1 rounded-md border bg-transparent px-2 text-sm"
              />
              <input
                value={taxRate}
                onChange={(event) => setTaxRate(event.target.value)}
                inputMode="decimal"
                className="h-8 w-20 rounded-md border bg-transparent px-2 text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={taxDefault}
                onChange={(event) => setTaxDefault(event.target.checked)}
              />
              Applies to every line by default
            </label>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add rate
            </button>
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
                <button
                  type="button"
                  onClick={() => removeTaxRate(rate.id)}
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${rate.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
