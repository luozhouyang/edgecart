"use client";

import * as React from "react";
import { Check, ChevronDown, Plus, Store as StoreIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { useStores, useCurrentStore } from "@/hooks/use-stores";
import { Store } from "@/types/store";

interface StoreSelectorProps {
  className?: string;
}

export function StoreSelector({ className }: StoreSelectorProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const { stores, isLoading, error } = useStores();
  const { currentStore, switchStore } = useCurrentStore();

  const handleStoreSelect = (store: Store) => {
    switchStore(store.id);
    setIsOpen(false);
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
                  // TODO: Implement create store functionality
                  setIsOpen(false);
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
    </div>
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