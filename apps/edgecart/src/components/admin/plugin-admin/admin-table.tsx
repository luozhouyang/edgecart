import type {
  AdminQuery,
  AdminTableCellValue,
  AdminTableBlock,
} from "@edgecart/plugin-blocks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AdminElementView, type AdminElementContext } from "./admin-element-renderer";

export interface AdminTableContext extends AdminElementContext {
  query: AdminQuery | undefined;
  onQueryChange: (query: AdminQuery) => void;
}

const relativeFormatter = new Intl.RelativeTimeFormat(undefined, {
  numeric: "auto",
});

function relativeTime(value: AdminTableCellValue): string {
  const date =
    typeof value === "number"
      ? new Date(value)
      : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    return String(value ?? "");
  }
  const diffMs = date.getTime() - Date.now();
  const thresholds: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 365 * 24 * 60 * 60 * 1_000],
    ["month", 30 * 24 * 60 * 60 * 1_000],
    ["week", 7 * 24 * 60 * 60 * 1_000],
    ["day", 24 * 60 * 60 * 1_000],
    ["hour", 60 * 60 * 1_000],
    ["minute", 60 * 1_000],
    ["second", 1_000],
  ];
  for (const [unit, size] of thresholds) {
    if (Math.abs(diffMs) >= size || unit === "second") {
      return relativeFormatter.format(Math.round(diffMs / size), unit);
    }
  }
  return date.toLocaleString();
}

function CellValue({
  value,
  format,
  context,
}: {
  value: AdminTableCellValue | undefined;
  format: AdminTableBlock["columns"][number]["format"];
  context: AdminTableContext;
}) {
  if (value === null || value === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  if (format === "element") {
    if (
      typeof value === "object" &&
      value !== null &&
      "type" in value &&
      (value.type === "button" ||
        value.type === "link" ||
        value.type === "menu")
    ) {
      return (
        <AdminElementView
          element={value}
          context={context}
        />
      );
    }
    return <span className="text-muted-foreground">Invalid action</span>;
  }
  if (format === "badge") {
    return (
      <Badge variant="outline" className="bg-muted/40">
        {String(value)}
      </Badge>
    );
  }
  if (format === "relative_time") {
    return (
      <time dateTime={String(value)} title={String(value)}>
        {relativeTime(value)}
      </time>
    );
  }
  if (format === "number") {
    return <span className="tabular-nums">{String(value)}</span>;
  }
  if (format === "code") {
    return <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{String(value)}</code>;
  }
  return <span className="break-words">{String(value)}</span>;
}

export function AdminTableView({
  block,
  context,
}: {
  block: AdminTableBlock;
  context: AdminTableContext;
}) {
  const cursor = context.query?.cursor;

  function toggleSort(key: string) {
    const direction =
      context.query?.sort === key && context.query.direction === "asc"
        ? "desc"
        : "asc";
    context.onQueryChange({
      ...context.query,
      sort: key,
      direction,
      cursor: undefined,
    });
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg border">
        <Table>
          <TableHeader className="bg-muted/40 text-left text-muted-foreground">
            <TableRow>
              {block.columns.map((column) => {
                const sorted = context.query?.sort === column.key;
                return (
                  <TableHead
                    key={column.key}
                    scope="col"
                    className="px-3 py-2 font-medium whitespace-nowrap"
                    aria-sort={
                      sorted
                        ? context.query?.direction === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                  >
                    {column.sortable ? (
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        onClick={() => toggleSort(column.key)}
                        className="h-auto gap-1 p-0 text-sm font-medium text-foreground"
                      >
                        {column.label || "Sort"}
                        <span aria-hidden="true">
                          {sorted
                            ? context.query?.direction === "asc"
                              ? "↑"
                              : "↓"
                            : "↕"}
                        </span>
                      </Button>
                    ) : (
                      column.label
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {block.rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={block.columns.length}
                  className="px-3 py-8 text-center text-muted-foreground"
                >
                  {block.empty_text ?? "No rows."}
                </TableCell>
              </TableRow>
            ) : (
              block.rows.map((row, rowIndex) => (
                <TableRow key={rowIndex}>
                  {block.columns.map((column) => (
                    <TableCell
                      key={column.key}
                      className="px-3 py-2 align-top whitespace-nowrap"
                    >
                      <CellValue
                        value={row[column.key]}
                        format={column.format}
                        context={context}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {(block.next_cursor || cursor) && (
        <Pagination className="mx-0 w-auto justify-end">
          <PaginationContent className="gap-2">
            {cursor && (
              <PaginationItem>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={context.disabled}
                  onClick={() =>
                    context.onQueryChange({
                      ...context.query,
                      cursor: undefined,
                    })
                  }
                >
                  First page
                </Button>
              </PaginationItem>
            )}
            {block.next_cursor && (
              <PaginationItem>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={context.disabled}
                  onClick={() =>
                    context.onQueryChange({
                      ...context.query,
                      cursor: block.next_cursor,
                    })
                  }
                >
                  Next page
                </Button>
              </PaginationItem>
            )}
          </PaginationContent>
        </Pagination>
      )}
    </div>
  );
}
