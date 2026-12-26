import { Badge } from "@/components/ui/badge";

const STATUS_TONES: Record<string, string> = {
  active:
    "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  disabled: "border-border bg-muted text-muted-foreground",
  failed:
    "border-destructive/30 bg-destructive/5 text-destructive",
  removed:
    "border-destructive/30 bg-destructive/5 text-destructive",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge
      variant="outline"
      className={`h-auto gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${
        STATUS_TONES[status] ?? "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200"
      }`}
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-full bg-current"
      />
      {status.replaceAll("_", " ")}
    </Badge>
  );
}

export function CapabilityList({
  capabilities,
  label = "Capabilities",
}: {
  capabilities: string[];
  label?: string;
}) {
  if (capabilities.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No {label.toLowerCase()} are declared.
      </p>
    );
  }
  return (
    <ul aria-label={label} className="flex flex-wrap gap-1.5">
      {capabilities.map((capability) => (
        <li
          key={capability}
          className="rounded-full border bg-muted/40 px-2 py-0.5 font-mono text-xs"
        >
          {capability}
        </li>
      ))}
    </ul>
  );
}
