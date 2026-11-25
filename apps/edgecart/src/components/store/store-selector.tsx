"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Plus, Store as StoreIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useStores, useCurrentStore, useCreateStore } from "@/hooks/use-stores";
import { Store } from "@/types/store";

interface StoreSelectorProps {
  className?: string;
}

export function StoreSelector({ className }: StoreSelectorProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [isCreateOpen, setIsCreateOpen] = React.useState(false);
  const { stores, isLoading, error } = useStores();
  const { currentStore, switchStore, setCurrentStore } = useCurrentStore();

  const handleStoreSelect = (store: Store) => {
    switchStore(store.id);
    setIsOpen(false);
  };

  const handleStoreCreated = (store: Store) => {
    setCurrentStore(store);
    setIsCreateOpen(false);
  };

  if (error) {
    return (
      <Card className={cn("w-full max-w-sm", className)}>
        <CardHeader>
          <CardTitle className="text-sm text-destructive">Error</CardTitle>
          <CardDescription>Failed to load stores</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className={cn("relative", className)}>
      <Button
        variant="outline"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full justify-between"
        disabled={isLoading}
      >
        <div className="flex items-center gap-2">
          <StoreIcon className="h-4 w-4" />
          <span className="truncate">
            {isLoading
              ? "Loading stores..."
              : currentStore
              ? currentStore.name
              : "Select a store"}
          </span>
        </div>
        <ChevronDown className="h-4 w-4 opacity-50" />
      </Button>

      {isOpen && (
        <div className="absolute top-full left-0 right-0 z-50 mt-1 bg-background border rounded-md shadow-lg">
          <div className="p-1">
            {stores.length === 0 ? (
              <div className="px-3 py-2 text-sm text-muted-foreground">
                No stores available
              </div>
            ) : (
              stores.map((store) => (
                <button
                  key={store.id}
                  onClick={() => handleStoreSelect(store)}
                  className={cn(
                    "w-full flex items-center gap-2 px-3 py-2 text-sm rounded-sm hover:bg-accent hover:text-accent-foreground",
                    currentStore?.id === store.id && "bg-accent"
                  )}
                >
                  <StoreIcon className="h-4 w-4" />
                  <div className="flex-1 text-left">
                    <div className="font-medium">{store.name}</div>
                    {store.description && (
                      <div className="text-xs text-muted-foreground truncate">
                        {store.description}
                      </div>
                    )}
                  </div>
                  {currentStore?.id === store.id && (
                    <Check className="h-4 w-4" />
                  )}
                </button>
              ))
            )}
            
            <div className="border-t mt-1 pt-1">
              <button
                onClick={() => {
                  setIsOpen(false);
                  setIsCreateOpen(true);
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-sm hover:bg-accent hover:text-accent-foreground"
              >
                <Plus className="h-4 w-4" />
                <span>Create new store</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Backdrop to close dropdown */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setIsOpen(false)}
        />
      )}

      {isCreateOpen && (
        <CreateStoreDialog
          onClose={() => setIsCreateOpen(false)}
          onCreated={handleStoreCreated}
        />
      )}
    </div>
  );
}

interface CreateStoreDialogProps {
  onClose: () => void;
  onCreated: (store: Store) => void;
}

function CreateStoreDialog({ onClose, onCreated }: CreateStoreDialogProps) {
  const { createStore, isCreating } = useCreateStore();
  const [name, setName] = React.useState("");
  const [handle, setHandle] = React.useState("");
  const [domain, setDomain] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [nameError, setNameError] = React.useState<string | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);

  const titleId = React.useId();
  const descriptionId = React.useId();
  const nameId = React.useId();
  const nameErrorId = React.useId();
  const handleId = React.useId();
  const domainId = React.useId();
  const descriptionFieldId = React.useId();
  const dialogRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  React.useEffect(() => {
    const dialog = dialogRef.current;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!isCreating) {
          event.preventDefault();
          onClose();
        }
        return;
      }

      if (event.key !== "Tab" || !dialog) {
        return;
      }

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.offsetParent !== null);

      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (active === last || !dialog.contains(active))
      ) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isCreating, onClose]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isCreating) {
      return;
    }

    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError("Store name is required.");
      document.getElementById(nameId)?.focus();
      return;
    }

    setNameError(null);
    setFormError(null);

    try {
      const store = await createStore({
        name: trimmedName,
        handle: handle.trim() || undefined,
        domain: domain.trim() || undefined,
        description: description.trim() || undefined,
      });
      onCreated(store);
    } catch (error) {
      setFormError(
        error instanceof Error && error.message
          ? error.message
          : "Failed to create store. Please try again."
      );
    }
  };

  if (typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/50"
        aria-hidden="true"
        onClick={() => {
          if (!isCreating) {
            onClose();
          }
        }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="relative max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border bg-background p-6 shadow-lg"
      >
        <button
          type="button"
          onClick={onClose}
          disabled={isCreating}
          aria-label="Close"
          className="absolute top-4 right-4 rounded-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="space-y-1 pr-8">
          <h2 id={titleId} className="text-base font-medium">
            Create a store
          </h2>
          <p id={descriptionId} className="text-sm text-muted-foreground">
            You become the owner. A default currency and locale are created with
            the store.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-4">
          <div className="space-y-2">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              name="name"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (nameError) {
                  setNameError(null);
                }
              }}
              placeholder="Acme"
              maxLength={120}
              autoComplete="off"
              autoFocus
              disabled={isCreating}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? nameErrorId : undefined}
            />
            {nameError && (
              <p id={nameErrorId} role="alert" className="text-xs text-destructive">
                {nameError}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor={handleId}>Handle</Label>
            <Input
              id={handleId}
              name="handle"
              value={handle}
              onChange={(event) => setHandle(event.target.value)}
              placeholder="acme"
              maxLength={80}
              autoComplete="off"
              disabled={isCreating}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor={domainId}>Domain</Label>
            <Input
              id={domainId}
              name="domain"
              value={domain}
              onChange={(event) => setDomain(event.target.value)}
              placeholder="acme.com"
              maxLength={253}
              autoComplete="off"
              disabled={isCreating}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor={descriptionFieldId}>Description</Label>
            <textarea
              id={descriptionFieldId}
              name="description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What does this store sell?"
              rows={3}
              maxLength={2000}
              disabled={isCreating}
              className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80"
            />
          </div>

          {formError && (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isCreating}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isCreating}>
              {isCreating ? "Creating..." : "Create store"}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}

interface StoreInfoCardProps {
  className?: string;
}

export function StoreInfoCard({ className }: StoreInfoCardProps) {
  const { currentStore } = useCurrentStore();

  if (!currentStore) {
    return (
      <Card className={cn("w-full", className)}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <StoreIcon className="h-5 w-5" />
            No Store Selected
          </CardTitle>
          <CardDescription>
            Please select a store to view its information
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card className={cn("w-full", className)}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <StoreIcon className="h-5 w-5" />
          {currentStore.name}
        </CardTitle>
        {currentStore.description && (
          <CardDescription>{currentStore.description}</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Status:</span>
            <span
              className={cn(
                "capitalize px-2 py-1 rounded-full text-xs",
                currentStore.status === "active" &&
                  "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
                currentStore.status === "inactive" &&
                  "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200",
                currentStore.status === "suspended" &&
                  "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
              )}
            >
              {currentStore.status}
            </span>
          </div>
          {currentStore.domain && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Domain:</span>
              <span>{currentStore.domain}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">Currency:</span>
            <span>
              {currentStore.supported_currencies?.find(
                (currency) => currency.is_default
              )?.currency_code ??
                currentStore.supported_currencies?.[0]?.currency_code ??
                "-"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Timezone:</span>
            <span>{currentStore.timezone}</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}