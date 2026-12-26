import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/common/select-field";
import { useConfirm } from "@/components/common/confirm-dialog";
import type {
  AdminActionElement,
  AdminButtonElement,
  AdminLinkElement,
  AdminMenuElement,
  AdminNavigateTarget,
} from "@edgecart/plugin-blocks";
import type { PluginHookResultValue } from "@edgecart/plugin-sdk";
import { useId, useState } from "react";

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
  const id = useId();
  const [value, setValue] = useState("");
  return (
    <div className="flex items-center gap-2 text-sm">
      <Label
        htmlFor={id}
        className="font-normal text-muted-foreground"
      >
        {element.label}
      </Label>
      <SelectField
        id={id}
        value={value}
        onValueChange={(next) => {
          if (!next) return;
          setValue(next);
          context.onAction(element, next, context.blockId);
          setValue("");
        }}
        options={element.items.map((item) => ({
          value: item.value,
          label: item.label,
        }))}
        placeholder="Select…"
        disabled={context.disabled}
        className="w-auto"
      />
    </div>
  );
}

export function AdminElementView({
  element,
  context,
}: {
  element: AdminActionElement;
  context: AdminElementContext;
}) {
  const confirm = useConfirm();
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
      onClick={async () => {
        if (element.confirm) {
          const confirmed = await confirm({
            title: element.confirm.title,
            description: element.confirm.text,
            confirmLabel: element.confirm.confirm,
            cancelLabel: element.confirm.deny,
            destructive: element.confirm.style === "danger",
          });
          if (!confirmed) {
            return;
          }
        }
        context.onAction(element, element.value, context.blockId);
      }}
    >
      {element.label}
    </Button>
  );
}
