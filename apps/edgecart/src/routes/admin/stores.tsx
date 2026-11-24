import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCreateStore, useStores } from "@/hooks/use-stores";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/admin/stores")({
  head: () => ({ meta: [{ title: "Stores — EdgeCart" }] }),
  component: StoresPage,
});

function StoresPage() {
  const { stores, count, isLoading, error } = useStores();
  const { createStore, isCreating, error: createError } = useCreateStore();
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [currency, setCurrency] = useState("usd");

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await createStore({
      name,
      handle: handle.trim() || undefined,
      currency_code: currency,
    });
    setName("");
    setHandle("");
  }

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-8">
      <div>
        <h1 className="text-2xl font-bold">Stores</h1>
        <p className="text-sm text-muted-foreground">
          {count} store{count === 1 ? "" : "s"} you are a member of.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Create a store</CardTitle>
          <CardDescription>
            You become the owner. A default currency and locale are created with
            the store.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="grid gap-4 sm:grid-cols-[1.2fr_1fr_0.6fr_auto]" onSubmit={onSubmit}>
            <div className="space-y-2">
              <Label htmlFor="store-name">Name</Label>
              <Input
                id="store-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Acme"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="store-handle">Handle</Label>
              <Input
                id="store-handle"
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
                placeholder="acme"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="store-currency">Currency</Label>
              <Input
                id="store-currency"
                value={currency}
                onChange={(event) => setCurrency(event.target.value)}
                placeholder="usd"
                maxLength={3}
              />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={isCreating || !name.trim()}>
                {isCreating ? "Creating..." : "Create"}
              </Button>
            </div>
          </form>
          {createError ? (
            <p className="mt-3 text-sm text-destructive">{createError.message}</p>
          ) : null}
        </CardContent>
      </Card>

      {error ? (
        <Card>
          <CardContent className="p-6 text-sm text-destructive">
            Failed to load stores: {error.message}
          </CardContent>
        </Card>
      ) : null}

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading stores...</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {stores.map((store) => {
            const defaultCurrency =
              store.supported_currencies.find((item) => item.is_default)
                ?.currency_code ??
              store.supported_currencies[0]?.currency_code ??
              "-";

            return (
              <Card key={store.id}>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between gap-2">
                    <span>{store.name}</span>
                    <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium capitalize text-muted-foreground">
                      {store.status}
                    </span>
                  </CardTitle>
                  <CardDescription>
                    {store.handle}
                    {store.domain ? ` · ${store.domain}` : ""}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2 text-sm text-muted-foreground">
                  <p>ID: {store.id}</p>
                  <p>Currency: {defaultCurrency}</p>
                  <p>Timezone: {store.timezone}</p>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {!isLoading && stores.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No stores yet. Create one above to start.
        </p>
      ) : null}
    </div>
  );
}
