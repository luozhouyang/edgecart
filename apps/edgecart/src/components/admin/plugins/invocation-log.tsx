import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { usePluginInvocations } from "@/hooks/use-plugins";
import { adminErrorMessage } from "@/lib/admin/api";

export function InvocationLog({ installId }: { installId: string }) {
  const { invocations, error, isLoading } = usePluginInvocations(installId);

  if (isLoading) {
    return <Skeleton className="mt-3 h-24 rounded-md" />;
  }

  if (error) {
    return (
      <p role="alert" className="mt-3 text-xs text-destructive">
        {adminErrorMessage(error)}
      </p>
    );
  }

  if (invocations.length === 0) {
    return (
      <p className="mt-3 text-xs text-muted-foreground">
        No invocations have been recorded for this installation.
      </p>
    );
  }

  return (
    <div className="mt-3 rounded-md border">
      <Table className="text-xs">
        <TableHeader className="bg-muted/40 text-left text-muted-foreground">
          <TableRow>
            <TableHead scope="col" className="px-3 py-2 font-medium">
              Time
            </TableHead>
            <TableHead scope="col" className="px-3 py-2 font-medium">
              Hook
            </TableHead>
            <TableHead scope="col" className="px-3 py-2 font-medium">
              Status
            </TableHead>
            <TableHead scope="col" className="px-3 py-2 text-right font-medium">
              Duration
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="divide-y">
          {invocations.map((invocation) => (
            <TableRow key={invocation.id}>
              <TableCell className="px-3 py-2 align-top whitespace-nowrap text-muted-foreground">
                {new Date(invocation.createdAt).toLocaleString()}
              </TableCell>
              <TableCell className="px-3 py-2 align-top font-mono">
                {invocation.hook}
              </TableCell>
              <TableCell className="px-3 py-2 align-top">
                <span
                  className={
                    invocation.status === "ok"
                      ? "font-medium text-emerald-700 dark:text-emerald-300"
                      : invocation.status === "error" ||
                          invocation.status === "timeout" ||
                          invocation.status === "rejected"
                        ? "font-medium text-destructive"
                        : "text-muted-foreground"
                  }
                >
                  {invocation.status}
                </span>
                {invocation.errorCode && (
                  <span className="block text-muted-foreground">
                    {invocation.errorCode}
                  </span>
                )}
              </TableCell>
              <TableCell className="px-3 py-2 text-right align-top whitespace-nowrap">
                {invocation.durationMs === null
                  ? "—"
                  : `${invocation.durationMs} ms`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
