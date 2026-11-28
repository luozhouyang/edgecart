import { Button } from "@/components/ui/button";
import type {
  PluginInstallationDTO,
  PluginReleaseDTO,
} from "@edgecart/commerce";
import type {
  AdminBlockResponse,
  AdminFormBlock,
  AdminPageDefinition,
  AdminQuery,
} from "@edgecart/plugin-blocks";
import type { PluginManifest } from "@edgecart/plugin-sdk";
import { usePluginAdminAction, usePluginAdminPage } from "@/hooks/use-plugin-admin";
import { adminErrorMessage } from "@/lib/admin/api";
import { Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AdminBlocks, type AdminBlockContext } from "./admin-block-renderer";
import { adminHref } from "./admin-element-renderer";

export interface AdminConsoleProps {
  installation: PluginInstallationDTO;
  release: PluginReleaseDTO;
  manifest: PluginManifest;
  pages: AdminPageDefinition[];
  page: string;
  query: AdminQuery | undefined;
  onQueryChange: (query: AdminQuery) => void;
}

function statusClass(status: string): string {
  return status === "active"
    ? "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
    : status === "disabled"
      ? "border-border bg-muted text-muted-foreground"
      : "border-destructive/30 bg-destructive/5 text-destructive";
}

function AdminToast({
  toast,
  onClose,
}: {
  toast: NonNullable<AdminBlockResponse["toast"]>;
  onClose: () => void;
}) {
  const tone =
    toast.type === "success"
      ? "border-emerald-600/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100"
      : toast.type === "error"
        ? "border-destructive/30 bg-destructive/5 text-destructive"
        : "border-border bg-muted text-foreground";
  return (
    <div
      role="status"
      className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${tone}`}
    >
      <span>{toast.message}</span>
      <button
        type="button"
        onClick={onClose}
        className="text-xs underline underline-offset-4"
      >
        Dismiss
      </button>
    </div>
  );
}

export function AdminConsole({
  installation,
  release,
  manifest,
  pages,
  page,
  query,
  onQueryChange,
}: AdminConsoleProps) {
  const {
    consolePage,
    error: pageError,
    isLoading,
    mutate,
  } = usePluginAdminPage(installation.id, page, query);
  const { runAction, isRunning } = usePluginAdminAction(
    installation.id,
    page,
    query
  );
  const navigate = useNavigate();
  const [override, setOverride] = useState<AdminBlockResponse | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [toast, setToast] = useState<AdminBlockResponse["toast"] | null>(null);

  useEffect(() => {
    setOverride(null);
    setActionError(null);
  }, [page, JSON.stringify(query ?? {})]);

  useEffect(() => {
    const next = consolePage?.toast;
    if (!next) return;
    setToast(next);
    const timer = window.setTimeout(() => setToast(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [consolePage]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const current = override ?? consolePage;
  const pluginName = manifest.name || installation.plugin_id;

  async function handleAction(
    type: "block_action" | "form_submit",
    args:
      | { action_id: string; block_id?: string; value?: unknown }
      | { action_id: string; block_id?: string; values: Record<string, unknown> }
  ) {
    setActionError(null);
    try {
      const response =
        type === "block_action"
          ? await runAction({
              type,
              action_id: args.action_id,
              block_id: args.block_id,
              value: "value" in args ? args.value : undefined,
            })
          : await runAction({
              type,
              action_id: args.action_id,
              block_id: args.block_id,
              values: (args as { values: Record<string, unknown> }).values,
            });
      if (response.toast) setToast(response.toast);
      if (response.navigate) {
        if (response.navigate.kind === "external") {
          window.open(
            adminHref(response.navigate, installation.id),
            "_blank",
            "noopener,noreferrer"
          );
        } else {
          void navigate({
            to: "/admin/plugins/$installId/$page",
            params: {
              installId: installation.id,
              page: response.navigate.path,
            },
          });
        }
      }
      if (response.refresh) {
        setOverride(null);
        await mutate();
      } else {
        setOverride(response);
      }
    } catch (actionFailure) {
      setActionError(adminErrorMessage(actionFailure));
    }
  }

  const context: AdminBlockContext = {
    installId: installation.id,
    disabled: isRunning,
    query,
    onQueryChange,
    onAction: (element, value, blockId) => {
      void handleAction("block_action", {
        action_id: element.action_id,
        block_id: blockId,
        value,
      });
    },
    onFormSubmit: (block: AdminFormBlock, values) => {
      void handleAction("form_submit", {
        action_id: block.submit.action_id,
        block_id: block.block_id,
        values,
      });
    },
  };

  return (
    <div className="mx-auto max-w-6xl p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <Link
            to="/admin/plugins"
            className="text-xs text-muted-foreground underline-offset-4 hover:underline"
          >
            ← Back to plugins
          </Link>
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold">
            {pluginName}
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusClass(installation.status)}`}
            >
              {installation.status.replaceAll("_", " ")}
            </span>
          </h1>
          <p className="text-sm text-muted-foreground">
            {installation.plugin_id} · v{installation.version}
            {manifest.publisher?.name ?? release.publisher_id
              ? ` · ${manifest.publisher?.name ?? release.publisher_id}`
              : ""}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isLoading || isRunning}
          onClick={() => {
            setOverride(null);
            void mutate();
          }}
        >
          {isLoading ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw aria-hidden="true" />
          )}
          Refresh
        </Button>
      </div>

      <div className="mt-4 flex items-start gap-2 rounded-lg border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          This console is rendered by the host. The plugin runs in a sandbox
          and cannot read the administrator session. Text, links and images are
          validated before rendering.
        </p>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[220px_1fr]">
        <nav aria-label="Plugin pages" className="space-y-1">
          {pages.map((entry) => (
            <Link
              key={entry.path}
              to="/admin/plugins/$installId/$page"
              params={{ installId: installation.id, page: entry.path }}
              aria-current={entry.path === page ? "page" : undefined}
              className={`block rounded-md px-3 py-2 text-sm ${
                entry.path === page
                  ? "bg-accent font-medium text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              }`}
            >
              {entry.label}
            </Link>
          ))}
        </nav>

        <section className="min-w-0 space-y-4" aria-live="polite">
          {toast && <AdminToast toast={toast} onClose={() => setToast(null)} />}

          {(pageError || actionError) && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            >
              {actionError ?? adminErrorMessage(pageError)}
            </div>
          )}

          {isLoading && !current ? (
            <div className="space-y-3">
              <div className="h-24 animate-pulse rounded-xl bg-muted" />
              <div className="h-48 animate-pulse rounded-xl bg-muted" />
            </div>
          ) : current ? (
            // Reset local block state (tabs, accordions, form drafts) when the
            // plugin navigates to another page; block ids are page-local.
            <AdminBlocks
              key={page}
              blocks={current.blocks}
              context={context}
            />
          ) : (
            <div className="rounded-lg border border-dashed px-4 py-12 text-center text-sm text-muted-foreground">
              This page did not return any content.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
