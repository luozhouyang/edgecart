import { Link } from "@tanstack/react-router";
import { Puzzle } from "lucide-react";

export function ConsoleMessage({
  title,
  detail,
}: {
  title: string;
  detail?: string;
}) {
  return (
    <div className="mx-auto max-w-3xl p-8">
      <Link
        to="/admin/plugins"
        className="text-xs text-muted-foreground underline-offset-4 hover:underline"
      >
        ← Back to plugins
      </Link>
      <div className="mt-4 flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-16 text-center">
        <Puzzle className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-lg font-semibold">{title}</h1>
        {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
}
