import { formatDate } from "@/components/admin/themes/theme-format";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { ThemeInstallation, ThemeRelease } from "@/hooks/use-themes";
import type { ThemeManifest } from "@edgecart/theme-sdk";

export function OverviewCard({
  installation,
  release,
  manifest,
  active,
}: {
  installation: ThemeInstallation;
  release: ThemeRelease | null;
  manifest: ThemeManifest | null;
  active: boolean;
}) {
  const slots = manifest?.slots ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Overview
          {active && (
            <Badge
              variant="outline"
              className="h-auto gap-1 rounded-full border-emerald-600/30 bg-emerald-500/10 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
            >
              Active
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          {manifest?.description ?? "No description provided by the theme."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Installation id</dt>
            <dd className="font-mono text-xs break-all">{installation.id}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Theme id</dt>
            <dd className="font-mono text-xs break-all">{installation.themeId}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Version</dt>
            <dd>{installation.version}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Status</dt>
            <dd>{installation.status.replaceAll("_", " ")}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Source</dt>
            <dd>{manifest?.publisher?.name ?? "Installed package"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">License</dt>
            <dd>{manifest?.license ?? "Not declared"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Runtime</dt>
            <dd>{manifest?.runtime ?? "Unknown"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Published</dt>
            <dd>{formatDate(release?.publishedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Trust hash</dt>
            <dd className="font-mono text-xs break-all">
              {installation.trustHash}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Manifest hash</dt>
            <dd className="font-mono text-xs break-all">
              {release?.manifestHash ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Bundle hash</dt>
            <dd className="font-mono text-xs break-all">
              {release?.bundleHash ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Slots</dt>
            <dd>
              {slots.length === 0 ? (
                <span className="text-muted-foreground">None declared</span>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {slots.map((slot) => (
                    <li
                      key={slot}
                      className="rounded-full border bg-muted/40 px-2 py-0.5 font-mono text-xs"
                    >
                      {slot}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}
