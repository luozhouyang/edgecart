import { PluginForm } from "@/components/storefront/plugin-form";
import { PluginIframe } from "@/components/storefront/plugin-iframe";
import { useStorefront } from "@/components/storefront/storefront-provider";
import type {
  StorefrontPluginUi,
  StorefrontPluginUiResponse,
} from "@/lib/storefront/plugin-ui";
import type {
  Block,
  PluginStorefrontSlot,
} from "@edgecart/plugin-blocks";
import { MessageCircle, X } from "lucide-react";
import {
  Component,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import useSWR from "swr";

/**
 * A single malformed block must not take down the host page. The API parses
 * blocks before returning them, so this only guards against renderer defects.
 */
class PluginBlocksBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Failed to render plugin blocks", error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const calloutTones: Record<string, string> = {
  info: "border-sky-500/30 bg-sky-500/5",
  success: "border-emerald-500/30 bg-emerald-500/5",
  warning: "border-amber-500/30 bg-amber-500/5",
  danger: "border-destructive/30 bg-destructive/5 text-destructive",
};

function BlockView({
  block,
  installId,
}: {
  block: Block;
  installId: string;
}) {
  switch (block.type) {
    case "heading": {
      if (block.level === 1) {
        return (
          <h1 className="text-2xl font-semibold tracking-tight">
            {block.text}
          </h1>
        );
      }
      if (block.level === 3) {
        return <h3 className="text-base font-semibold">{block.text}</h3>;
      }
      return (
        <h2 className="text-lg font-semibold tracking-tight">
          {block.text}
        </h2>
      );
    }
    case "text":
      return (
        <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
          {block.text}
        </p>
      );
    case "callout":
      return (
        <div
          className={`space-y-1 rounded-xl border p-4 text-sm ${
            calloutTones[block.tone ?? "info"] ?? calloutTones.info
          }`}
        >
          {block.title && <p className="font-medium">{block.title}</p>}
          <p className="whitespace-pre-line leading-relaxed">{block.text}</p>
        </div>
      );
    case "stat":
      return (
        <div className="rounded-xl border p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {block.label}
          </p>
          <p className="mt-1 text-xl font-semibold">{block.value}</p>
          {block.hint && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {block.hint}
            </p>
          )}
        </div>
      );
    case "divider":
      return <hr className="border-border" />;
    case "table":
      return (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left text-sm">
            {block.caption && (
              <caption className="px-4 pt-3 text-left text-xs text-muted-foreground">
                {block.caption}
              </caption>
            )}
            <thead className="bg-muted/50">
              <tr>
                {block.columns.map((column) => (
                  <th
                    key={column.key}
                    scope="col"
                    className="whitespace-nowrap px-4 py-2 font-medium"
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {block.columns.map((column) => (
                    <td key={column.key} className="px-4 py-2">
                      {row[column.key] === undefined
                        ? ""
                        : String(row[column.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "link": {
      const external = /^https?:\/\//i.test(block.href);
      return (
        <a
          href={block.href}
          {...(external ? { target: "_blank" } : {})}
          rel="noopener noreferrer"
          className={
            block.variant === "secondary"
              ? "inline-flex h-10 items-center rounded-lg border px-5 text-sm font-medium hover:bg-muted"
              : "inline-flex h-10 items-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          }
        >
          {block.label}
        </a>
      );
    }
    case "form":
      return <PluginForm installId={installId} block={block} />;
    case "iframe":
      return <PluginIframe block={block} />;
    default:
      return null;
  }
}

/** Renders one plugin's contribution to a slot. */
export function PluginSlotContent({
  plugins,
  slot,
}: {
  plugins: StorefrontPluginUi[];
  slot: PluginStorefrontSlot;
}) {
  return (
    <>
      {plugins.map((plugin) => {
        const blocks = plugin.slots[slot] ?? [];
        if (blocks.length === 0) return null;
        return (
          <PluginBlocksBoundary key={plugin.install_id}>
            <section
              className="space-y-4"
              data-plugin-id={plugin.plugin_id}
            >
              {blocks.map((block, index) => (
                <BlockView
                  key={`${plugin.install_id}:${index}`}
                  block={block}
                  installId={plugin.install_id}
                />
              ))}
            </section>
          </PluginBlocksBoundary>
        );
      })}
    </>
  );
}

function usePluginSlot(slot: PluginStorefrontSlot) {
  const { config, request } = useStorefront();
  return useSWR<StorefrontPluginUiResponse>(
    ["storefront-plugin-ui", config.store.id, slot],
    () =>
      request<StorefrontPluginUiResponse>(
        `/store/plugins/ui?slot=${encodeURIComponent(slot)}`
      ),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );
}

/**
 * Host placement for a plugin slot. The API, parsing and rendering are all
 * fail-open: a missing or broken plugin simply contributes nothing.
 */
export function PluginSlot({
  slot,
  className,
}: {
  slot: PluginStorefrontSlot;
  className?: string;
}) {
  const { data } = usePluginSlot(slot);
  const plugins = data?.plugins ?? [];
  if (plugins.length === 0) return null;

  return (
    <div className={className ?? "space-y-4"}>
      <PluginSlotContent plugins={plugins} slot={slot} />
    </div>
  );
}

/**
 * Floating launcher shown only when an installed plugin declares the chat
 * slot. The chat slot is the only one fetched until the buyer opens it.
 */
export function PluginChat() {
  const { data } = usePluginSlot("storefront.chat");
  const [open, setOpen] = useState(false);
  const plugins = data?.plugins ?? [];

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (plugins.length === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open plugin chat"
        className="fixed bottom-5 right-5 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-opacity hover:opacity-90"
      >
        <MessageCircle className="h-5 w-5" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Plugin chat"
          className="fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center"
        >
          <button
            type="button"
            aria-label="Close plugin chat"
            onClick={() => setOpen(false)}
            className="absolute inset-0 cursor-default bg-black/40"
          />
          <div className="relative z-10 flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border bg-background shadow-xl">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <h2 className="text-sm font-semibold">Chat</h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close plugin chat"
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-4">
              <PluginSlotContent
                plugins={plugins}
                slot="storefront.chat"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
