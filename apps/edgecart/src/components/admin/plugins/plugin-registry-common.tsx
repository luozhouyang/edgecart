import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { adminErrorMessage } from "@/lib/admin/api";

export function ErrorPanel({ error }: { error: Error | null | undefined }) {
  if (!error) return null;
  return <Alert variant="destructive">{adminErrorMessage(error)}</Alert>;
}

export function StatusBadge({ value }: { value: string }) {
  const tone =
    value === "approved"
      ? "bg-emerald-500/10 text-emerald-700"
      : value === "rejected"
        ? "bg-destructive/10 text-destructive"
        : "bg-amber-500/10 text-amber-700";
  return (
    <Badge variant="outline" className={`h-auto py-0.5 ${tone}`}>
      {value}
    </Badge>
  );
}
