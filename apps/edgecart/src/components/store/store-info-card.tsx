import { Store as StoreIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useCurrentStore } from "@/hooks/use-stores";
import { cn } from "@/lib/utils";

export function StoreInfoCard({ className }: { className?: string }) {
  const { currentStore } = useCurrentStore();

  if (!currentStore) {
    return (
      <Card className={cn("w-full", className)}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <StoreIcon className="h-5 w-5" />
            Store unavailable
          </CardTitle>
          <CardDescription>
            The admin could not load the deployment&apos;s store.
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
            <Badge
              variant="outline"
              className={cn(
                "h-auto py-1 capitalize",
                currentStore.status === "active" &&
                  "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
                currentStore.status === "inactive" &&
                  "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200",
                currentStore.status === "suspended" &&
                  "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
              )}
            >
              {currentStore.status}
            </Badge>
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
              {currentStore.supportedCurrencies?.find(
                (currency) => currency.isDefault
              )?.currencyCode ??
                currentStore.supportedCurrencies?.[0]?.currencyCode ??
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
