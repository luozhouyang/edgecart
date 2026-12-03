import { Button } from "@/components/ui/button";
import type {
  AdminActionElement,
  AdminButtonElement,
  AdminLinkElement,
  AdminMenuElement,
  AdminNavigateTarget,
} from "@edgecart/plugin-blocks";
import type { PluginHookResultValue } from "@edgecart/plugin-sdk";

export interface AdminElementContext {
  installId: string;
  blockId?: string;
  disabled: boolean;
  onAction: (
    button: AdminButtonElement | AdminMenuElement,
    value?: PluginHookResultValue,
    blockId?: string
  ) => void;
}

export function adminHref(target: AdminNavigateTarget, installId: string): string {
  if (target.kind === "external") {
    // The server already rejects non-HTTPS targets. Re-checking here keeps a
    // compromised or stale API response from turning into a javascript: link.
    try {
      const url = new URL(target.url);
      return url.protocol === "https:" ? url.toString() : "#";
    } catch {
      return "#";
    }
  }
  if (!/^[a-z][a-z0-9-]*$/.test(target.path)) {
    return "#";
  }
  return `/admin/plugins/${encodeURIComponent(installId)}/${encodeURIComponent(target.path)}`;
}

function buttonVariant(
  style: AdminButtonElement["style"] | AdminMenuElement["style"]
): "default" | "outline" | "secondary" | "destructive" {
  switch (style) {
    case "danger":
      return "destructive";
    case "primary":
      return "default";
    case "secondary":
      return "secondary";
    default:
      return "outline";
  }
}

function LinkElementView({
  element,
  installId,
}: {
  element: AdminLinkElement;
  installId: string;
}) {
  const href = adminHref(element.target, installId);
  const className =
    element.appearance === "primary"
      ? "text-sm font-medium text-primary underline-offset-4 hover:underline"
      : "text-sm font-medium underline-offset-4 hover:underline";
  if (element.target.kind === "external") {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {element.label}
      </a>
    );
  }
  return (
    <a href={href} className={className}>
      {element.label}
    </a>
  );
}

function MenuElementView({
  element,
  context,
}: {
  element: AdminMenuElement;
  context: AdminElementContext;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{element.label}</span>
      <select
        defaultValue=""
        disabled={context.disabled}
        onChange={(event) => {
          const value = event.target.value;
          event.target.value = "";
          if (value) {
            context.onAction(element, value, context.blockId);
          }
        }}
        className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <option value="" disabled>
          Select…
        </option>
        {element.items.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function AdminElementView({
  element,
  context,
}: {
  element: AdminActionElement;
  context: AdminElementContext;
}) {
  if (element.type === "link") {
    return <LinkElementView element={element} installId={context.installId} />;
  }
  if (element.type === "menu") {
    return <MenuElementView element={element} context={context} />;
  }

  return (
    <Button
      type="button"
      size="sm"
      variant={buttonVariant(element.style)}
      disabled={context.disabled}
      onClick={() => {
        if (
          element.confirm &&
          !window.confirm(
            `${element.confirm.title}\n\n${element.confirm.text}`
          )
        ) {
          return;
        }
        context.onAction(element, element.value, context.blockId);
      }}
    >
      {element.label}
    </Button>
  );
}
