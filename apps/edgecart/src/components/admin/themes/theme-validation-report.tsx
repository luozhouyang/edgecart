import { formatBytes } from "@/components/admin/themes/theme-format";
import { groupThemeIssues } from "@/lib/theme/admin-ui";
import type { ThemeValidationReport } from "@edgecart/theme-package";
import { CheckCircle2, ShieldAlert } from "lucide-react";

export function ValidationReport({ report }: { report: ThemeValidationReport }) {
  const grouped = groupThemeIssues(report.issues);
  const paths = Object.keys(grouped).sort();
  const errorCount = report.issues.filter(
    (issue) => issue.severity === "error"
  ).length;
  const warningCount = report.issues.filter(
    (issue) => issue.severity === "warning"
  ).length;

  return (
    <div
      className={`space-y-3 rounded-lg border p-4 ${
        report.ok
          ? "border-emerald-600/30 bg-emerald-500/5"
          : "border-destructive/30 bg-destructive/5"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {report.ok ? (
          <CheckCircle2
            className="h-4 w-4 text-emerald-700 dark:text-emerald-300"
            aria-hidden="true"
          />
        ) : (
          <ShieldAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
        )}
        <p className="text-sm font-medium">
          {report.ok ? "Validation passed" : "Validation failed"}
        </p>
        <p className="text-xs text-muted-foreground">
          {errorCount} error{errorCount === 1 ? "" : "s"} · {warningCount}{" "}
          warning{warningCount === 1 ? "" : "s"} · {report.summary.files} files
          · {formatBytes(report.summary.bytes)} · {report.summary.templates}{" "}
          templates · {report.summary.sections} sections ·{" "}
          {report.summary.assets} assets
        </p>
      </div>

      {paths.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No validation issues were reported.
        </p>
      ) : (
        <ul className="space-y-3">
          {paths.map((path) => (
            <li key={path}>
              <p className="font-mono text-xs font-medium">{path}</p>
              <ul className="mt-1 space-y-1">
                {(grouped[path] ?? []).map((issue, index) => (
                  <li
                    key={`${issue.code}-${index}`}
                    className={`text-xs ${
                      issue.severity === "error"
                        ? "text-destructive"
                        : "text-amber-800 dark:text-amber-200"
                    }`}
                  >
                    <span className="font-semibold uppercase">
                      {issue.severity}
                    </span>{" "}
                    <span className="font-mono">{issue.code}</span>{" "}
                    {issue.message}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
