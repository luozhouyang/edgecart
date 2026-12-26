import { Badge } from "@/components/ui/badge";

export function StatusBadge({ value }: { value: string }) {
  const tone =
    value.includes("refund") || value === "canceled" || value === "not_paid"
      ? "bg-destructive/10 text-destructive"
      : value.startsWith("partially")
        ? "bg-amber-500/10 text-amber-700"
        : value === "captured" ||
            value === "authorized" ||
            value === "fulfilled" ||
            value === "delivered" ||
            value === "shipped"
          ? "bg-emerald-500/10 text-emerald-700"
          : "bg-muted text-muted-foreground";
  return (
    <Badge variant="secondary" className={tone}>
      {value.replaceAll("_", " ")}
    </Badge>
  );
}
