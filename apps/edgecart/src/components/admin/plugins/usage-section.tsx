import { ErrorPanel } from "@/components/admin/plugins/plugin-registry-common";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  currentPeriod,
  usePluginRegistryUsage,
} from "@/hooks/use-plugin-registry";
import { useState } from "react";

export function UsageSection() {
  const [period, setPeriod] = useState(currentPeriod());
  const { usage, error, isLoading } = usePluginRegistryUsage(period);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Monthly usage</CardTitle>
        <CardDescription>
          Invocation counters recorded per installation and UTC month.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ErrorPanel error={error} />
        <div className="flex flex-col gap-1 sm:max-w-48">
          <Label htmlFor="usage-period">Period</Label>
          <Input
            id="usage-period"
            type="month"
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
          />
        </div>
        {isLoading ? (
          <Skeleton className="h-24 rounded-lg" />
        ) : usage.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No invocations recorded for {period}.
          </p>
        ) : (
          <div className="rounded-lg border">
            <Table className="text-sm">
              <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-4 py-2.5">Installation</TableHead>
                  <TableHead className="px-4 py-2.5 text-right">Invocations</TableHead>
                  <TableHead className="px-4 py-2.5 text-right">Errors</TableHead>
                  <TableHead className="px-4 py-2.5">Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y">
                {usage.map((row) => (
                  <TableRow key={row.installId}>
                    <TableCell className="px-4 py-3 font-mono text-xs">
                      {row.installId}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right">
                      {row.invocations}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right">{row.errors}</TableCell>
                    <TableCell className="px-4 py-3 text-muted-foreground">
                      {new Date(row.updatedAt).toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
