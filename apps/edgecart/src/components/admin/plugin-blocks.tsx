import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  isSafeBlockUrl,
  parseAdminConfig,
  PluginBlockError,
  type AdminConfig,
  type Block,
  type CalloutBlock,
  type FormBlock,
  type FormField,
  type HeadingBlock,
  type IframeBlock,
  type LinkBlock,
  type TableBlock,
} from "@edgecart/plugin-blocks";
import { useId } from "react";

/**
 * Renders declarative plugin UI. Every plugin-provided value becomes a React
 * text node or an attribute; nothing is interpreted as HTML. Forms are
 * read-only because the admin has no plugin form endpoint, and iframes are
 * sandboxed without same-origin access.
 */
export function PluginBlocks({ blocks }: { blocks: Block[] }) {
  if (blocks.length === 0) {
    return null;
  }
  return (
    <div className="space-y-4">
      {blocks.map((block, index) => (
        <PluginBlock key={index} block={block} />
      ))}
    </div>
  );
}

function PluginBlock({ block }: { block: Block }) {
  switch (block.type) {
    case "heading":
      return <HeadingView block={block} />;
    case "text":
      return (
        <p className="break-words text-sm whitespace-pre-line">{block.text}</p>
      );
    case "callout":
      return <CalloutView block={block} />;
    case "stat":
      return (
        <Card size="sm">
          <CardContent className="space-y-1">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {block.label}
            </p>
            <p className="text-lg font-semibold">{block.value}</p>
            {block.hint && (
              <p className="text-xs text-muted-foreground">{block.hint}</p>
            )}
          </CardContent>
        </Card>
      );
    case "divider":
      return <hr className="border-border" />;
    case "table":
      return <TableView block={block} />;
    case "link":
      return <LinkView block={block} />;
    case "form":
      return <FormView block={block} />;
    case "iframe":
      return <IframeView block={block} />;
    default:
      return null;
  }
}

const HEADING_TAGS = {
  1: "h3",
  2: "h4",
  3: "h5",
} as const;

const HEADING_CLASSES = {
  1: "text-base font-semibold",
  2: "text-sm font-semibold",
  3: "text-sm font-medium text-muted-foreground",
} as const;

function HeadingView({ block }: { block: HeadingBlock }) {
  const level = block.level ?? 2;
  const Tag = HEADING_TAGS[level];
  return <Tag className={HEADING_CLASSES[level]}>{block.text}</Tag>;
}

const CALLOUT_CLASSES: Record<
  NonNullable<CalloutBlock["tone"]>,
  string
> = {
  info: "border-border bg-muted/40 text-foreground",
  success:
    "border-emerald-600/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200",
  warning:
    "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200",
  danger:
    "border-destructive/30 bg-destructive/5 text-destructive",
};

function CalloutView({ block }: { block: CalloutBlock }) {
  const tone = block.tone ?? "info";
  return (
    <div
      role="note"
      className={`rounded-lg border px-3 py-2.5 text-sm ${CALLOUT_CLASSES[tone]}`}
    >
      {block.title && <p className="font-semibold">{block.title}</p>}
      <p className="break-words whitespace-pre-line">{block.text}</p>
    </div>
  );
}

function TableView({ block }: { block: TableBlock }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        {block.caption && (
          <caption className="border-b bg-muted/40 px-3 py-2 text-left text-xs font-medium text-muted-foreground">
            {block.caption}
          </caption>
        )}
        <thead className="bg-muted/30 text-left text-xs tracking-wide text-muted-foreground uppercase">
          <tr>
            {block.columns.map((column) => (
              <th key={column.key} scope="col" className="px-3 py-2 font-medium">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {block.rows.length === 0 ? (
            <tr>
              <td
                colSpan={block.columns.length}
                className="px-3 py-3 text-muted-foreground"
              >
                No rows.
              </td>
            </tr>
          ) : (
            block.rows.map((row, index) => (
              <tr key={index}>
                {block.columns.map((column) => (
                  <td key={column.key} className="px-3 py-2 align-top">
                    {row[column.key] ?? ""}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function isExternalHttpUrl(href: string): boolean {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const LINK_CLASSES = {
  primary:
    "bg-primary text-primary-foreground hover:bg-primary/80",
  secondary:
    "border border-border bg-background hover:bg-muted",
} as const;

function LinkView({ block }: { block: LinkBlock }) {
  const className = `inline-flex w-fit items-center rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${LINK_CLASSES[block.variant ?? "secondary"]}`;

  // The parser enforces this as well; refusing unsafe URLs here means a
  // caller that bypasses the parser still cannot emit a dangerous href.
  if (!isSafeBlockUrl(block.href)) {
    return <span className="text-sm text-muted-foreground">{block.label}</span>;
  }

  if (isExternalHttpUrl(block.href)) {
    return (
      <a
        href={block.href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {block.label}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }

  return (
    <a href={block.href} className={className}>
      {block.label}
    </a>
  );
}

function fieldControlId(baseId: string, field: FormField): string {
  return `${baseId}-${field.name}`;
}

function FieldControl({
  field,
  id,
}: {
  field: FormField;
  id: string;
}) {
  switch (field.type) {
    case "textarea":
      return (
        <textarea
          id={id}
          name={field.name}
          placeholder={field.placeholder}
          required={field.required}
          disabled
          rows={3}
          className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
        />
      );
    case "select":
      return (
        <select
          id={id}
          name={field.name}
          required={field.required}
          disabled
          defaultValue=""
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
        >
          <option value="" disabled>
            Select…
          </option>
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case "checkbox":
      return (
        <input
          id={id}
          name={field.name}
          type="checkbox"
          required={field.required}
          disabled
          className="h-4 w-4 disabled:cursor-not-allowed disabled:opacity-60"
        />
      );
    case "number":
      return (
        <input
          id={id}
          name={field.name}
          type="number"
          placeholder={field.placeholder}
          required={field.required}
          disabled
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
        />
      );
    case "email":
      return (
        <input
          id={id}
          name={field.name}
          type="email"
          placeholder={field.placeholder}
          required={field.required}
          disabled
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
        />
      );
    default:
      return (
        <input
          id={id}
          name={field.name}
          type="text"
          placeholder={field.placeholder}
          required={field.required}
          disabled
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
        />
      );
  }
}

function FormView({ block }: { block: FormBlock }) {
  const baseId = useId();
  const noteId = `${baseId}-note`;

  return (
    <div className="rounded-lg border p-3">
      {block.title && <p className="text-sm font-semibold">{block.title}</p>}
      {block.description && (
        <p className="mt-1 text-xs text-muted-foreground">{block.description}</p>
      )}
      <fieldset
        disabled
        aria-describedby={noteId}
        className="mt-3 space-y-3"
      >
        {block.fields.map((field) => {
          const id = fieldControlId(baseId, field);
          return (
            <div key={field.name} className="space-y-1.5">
              <Label htmlFor={id}>
                {field.label}
                {field.required && (
                  <span className="text-destructive" aria-hidden="true">
                    *
                  </span>
                )}
              </Label>
              <FieldControl field={field} id={id} />
            </div>
          );
        })}
      </fieldset>
      <p id={noteId} className="mt-2 text-xs text-muted-foreground">
        This form is read-only in the admin.
      </p>
    </div>
  );
}

function IframeView({ block }: { block: IframeBlock }) {
  if (!isSafeBlockUrl(block.src)) {
    return (
      <p className="text-sm text-muted-foreground">
        This embedded view uses an unsupported URL.
      </p>
    );
  }
  return (
    <iframe
      src={block.src}
      title={block.title}
      height={block.height ?? 480}
      loading="lazy"
      referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-forms"
      className="w-full rounded-lg border bg-background"
    />
  );
}

export interface PluginAdminConfigResult {
  config: AdminConfig | null;
  error: PluginBlockError | null;
}

/**
 * Parses the `admin` section of a release manifest without letting a bad
 * manifest escape into a route render.
 */
export function readPluginAdmin(
  manifest: Record<string, unknown> | null | undefined
): PluginAdminConfigResult {
  try {
    return { config: parseAdminConfig(manifest?.admin), error: null };
  } catch (error) {
    return {
      config: null,
      error:
        error instanceof PluginBlockError
          ? error
          : new PluginBlockError(
              error instanceof Error
                ? error.message
                : "Invalid plugin admin configuration"
            ),
    };
  }
}
