import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { SelectField } from "@/components/common/select-field";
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
  type LinkBlock,
  type TableBlock,
} from "@edgecart/plugin-blocks";
import type { PluginManifest } from "@edgecart/plugin-sdk";
import { useId } from "react";

/**
 * Renders declarative plugin UI. Every plugin-provided value becomes a React
 * text node or an attribute; nothing is interpreted as HTML. Admin blocks are
 * read-only: forms and iframes are rejected by the parser, and interactive
 * consoles use the host-rendered Block Kit renderer instead.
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
    <Alert
      role="note"
      variant={tone === "danger" ? "destructive" : "default"}
      className={`px-3 py-2.5 text-sm ${CALLOUT_CLASSES[tone]}`}
    >
      {block.title && <AlertTitle className="font-semibold">{block.title}</AlertTitle>}
      <AlertDescription className="break-words whitespace-pre-line text-current">
        {block.text}
      </AlertDescription>
    </Alert>
  );
}

function TableView({ block }: { block: TableBlock }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <Table className="caption-top">
        {block.caption && (
          <TableCaption className="mt-0 border-b bg-muted/40 px-3 py-2 text-left text-xs font-medium text-muted-foreground">
            {block.caption}
          </TableCaption>
        )}
        <TableHeader className="bg-muted/30 text-left text-xs tracking-wide text-muted-foreground uppercase">
          <TableRow>
            {block.columns.map((column) => (
              <TableHead
                key={column.key}
                scope="col"
                className="px-3 py-2 font-medium"
              >
                {column.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {block.rows.length === 0 ? (
            <TableRow>
              <TableCell
                colSpan={block.columns.length}
                className="px-3 py-3 text-muted-foreground"
              >
                No rows.
              </TableCell>
            </TableRow>
          ) : (
            block.rows.map((row, index) => (
              <TableRow key={index}>
                {block.columns.map((column) => (
                  <TableCell
                    key={column.key}
                    className="px-3 py-2 align-top"
                  >
                    {row[column.key] ?? ""}
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </Card>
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

function LinkView({ block }: { block: LinkBlock }) {
  // The parser enforces this as well; refusing unsafe URLs here means a
  // caller that bypasses the parser still cannot emit a dangerous href.
  if (!isSafeBlockUrl(block.href)) {
    return <span className="text-sm text-muted-foreground">{block.label}</span>;
  }

  const variant = block.variant === "primary" ? "default" : "outline";

  if (isExternalHttpUrl(block.href)) {
    return (
      <Button
        nativeButton={false}
        variant={variant}
        className="w-fit"
        render={
          <a
            href={block.href}
            target="_blank"
            rel="noopener noreferrer"
          />
        }
      >
        {block.label}
        <span className="sr-only"> (opens in a new tab)</span>
      </Button>
    );
  }

  return (
    <Button
      nativeButton={false}
      variant={variant}
      className="w-fit"
      render={<a href={block.href} />}
    >
      {block.label}
    </Button>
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
        <Textarea
          id={id}
          name={field.name}
          placeholder={field.placeholder}
          required={field.required}
          disabled
          rows={3}
          className="resize-y"
        />
      );
    case "select":
      return (
        <SelectField
          id={id}
          name={field.name}
          required={field.required}
          disabled
          value=""
          onValueChange={() => undefined}
          placeholder="Select…"
          options={(field.options ?? []).map((option) => ({
            value: option.value,
            label: option.label,
          }))}
        />
      );
    case "checkbox":
      return (
        <Checkbox
          id={id}
          name={field.name}
          required={field.required}
          disabled
        />
      );
    case "number":
      return (
        <Input
          id={id}
          name={field.name}
          type="number"
          placeholder={field.placeholder}
          required={field.required}
          disabled
        />
      );
    case "email":
      return (
        <Input
          id={id}
          name={field.name}
          type="email"
          placeholder={field.placeholder}
          required={field.required}
          disabled
        />
      );
    default:
      return (
        <Input
          id={id}
          name={field.name}
          type="text"
          placeholder={field.placeholder}
          required={field.required}
          disabled
        />
      );
  }
}

function FormView({ block }: { block: FormBlock }) {
  const baseId = useId();
  const noteId = `${baseId}-note`;

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="px-3 pt-3 pb-0">
        {block.title && <CardTitle className="text-sm">{block.title}</CardTitle>}
        {block.description && (
          <CardDescription className="text-xs">
            {block.description}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="p-3">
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
      </CardContent>
    </Card>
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
  manifest: PluginManifest | null | undefined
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
