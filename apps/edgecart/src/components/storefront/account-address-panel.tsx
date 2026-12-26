import { useStorefront } from "@/components/storefront/storefront-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { CustomerDTO } from "@edgecart/contract";
import { useState, type FormEvent } from "react";

export function AddressPanel({
  addresses,
  onChange,
}: {
  addresses: CustomerDTO["addresses"];
  onChange: () => void;
}) {
  const { api } = useStorefront();
  const [open, setOpen] = useState(false);
  const [address1, setAddress1] = useState("");
  const [city, setCity] = useState("");
  const [country, setCountry] = useState("US");
  const [postal, setPostal] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function addAddress(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await api.customers.addresses.create({
        address1: address1.trim(),
        city: city.trim(),
        countryCode: country.trim().toLowerCase(),
        postalCode: postal.trim() || undefined,
        isDefaultShipping: addresses.length === 0,
        isDefaultBilling: addresses.length === 0,
      });
      setAddress1("");
      setCity("");
      setPostal("");
      setOpen(false);
      onChange();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save address.",
      );
    }
  }

  async function removeAddress(id: string) {
    setError(null);
    try {
      await api.customers.addresses.delete(id);
      onChange();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not remove address.",
      );
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle>
          <h2 className="text-base font-semibold">Addresses</h2>
        </CardTitle>
        <Button
          type="button"
          variant="link"
          onClick={() => setOpen((current) => !current)}
          className="h-auto p-0 text-sm underline underline-offset-4"
        >
          {open ? "Cancel" : "Add address"}
        </Button>
      </CardHeader>

      <CardContent>
        {error && <p className="text-sm text-destructive">{error}</p>}

        {open && (
          <form onSubmit={addAddress} className="mt-3 space-y-2">
            <Input
              value={address1}
              onChange={(event) => setAddress1(event.target.value)}
              placeholder="Address"
              required
              className="h-9 px-2"
            />
            <div className="flex gap-2">
              <Input
                value={city}
                onChange={(event) => setCity(event.target.value)}
                placeholder="City"
                required
                className="h-9 flex-1 px-2"
              />
              <Input
                value={country}
                onChange={(event) => setCountry(event.target.value)}
                placeholder="US"
                required
                className="h-9 w-20 px-2 uppercase"
              />
              <Input
                value={postal}
                onChange={(event) => setPostal(event.target.value)}
                placeholder="ZIP"
                className="h-9 w-24 px-2"
              />
            </div>
            <Button
              type="submit"
              className="h-auto bg-foreground px-3 py-1.5 text-background hover:bg-foreground/90"
            >
              Save address
            </Button>
          </form>
        )}

        {addresses.length === 0 ? (
          <p className="text-sm text-muted-foreground">No addresses yet.</p>
        ) : (
          <ul className="divide-y">
            {addresses.map((address) => (
              <li
                key={address.id}
                className="flex items-start justify-between py-2.5 text-sm"
              >
                <span>
                  <span className="block">
                    {address.address1}
                    {address.address2 ? `, ${address.address2}` : ""}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {[address.city, address.postalCode, address.countryCode]
                      .filter(Boolean)
                      .join(", ")}
                    {address.isDefaultShipping ? " · default" : ""}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => removeAddress(address.id)}
                  className="h-auto p-0 text-xs text-muted-foreground hover:bg-transparent hover:text-destructive"
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
