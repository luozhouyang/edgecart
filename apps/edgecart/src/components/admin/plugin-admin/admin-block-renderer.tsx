import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  AdminBlock,
  AdminFormBlock,
  AdminQuery,
  AdminTabBlock,
  AdminFormValues,
} from "@edgecart/plugin-blocks";
import { isSafeBlockUrl } from "@edgecart/plugin-blocks";
import { useState } from "react";
import { AdminChartView } from "./admin-chart";
import {
  AdminElementView,
  type AdminElementContext,
} from "./admin-element-renderer";
import { AdminFormView } from "./admin-form";
import { AdminTableView, type AdminTableContext } from "./admin-table";

export interface AdminBlockContext extends AdminElementContext {
  query: AdminQuery | undefined;
  onQueryChange: (query: AdminQuery) => void;
  onFormSubmit: (block: AdminFormBlock, values: AdminFormValues) => void;
}

function TabsView({
  block,
  context,
}: {
  block: AdminTabBlock;
  context: AdminBlockContext;
}) {
  const [active, setActive] = useState(block.default_tab ?? 0);
  const panel = block.panels[active] ?? block.panels[0];
  return (
    <Tabs
      value={String(active)}
      onValueChange={(next) => setActive(Number(next))}
      className="gap-3"
    >
      <TabsList variant="line" className="w-full justify-start border-b">
        {block.panels.map((entry, index) => (
          <TabsTrigger key={`${entry.label}-${index}`} value={String(index)}>
            {entry.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={String(active)}>
        <AdminBlocks blocks={panel?.blocks ?? []} context={context} />
      </TabsContent>
    </Tabs>
  );
}

function BlockView({
  block,
  context,
}: {
  block: AdminBlock;
  context: AdminBlockContext;
}) {
  // Elements inside a block report that block's id, so the plugin can tell
  // two identical action ids on one page apart.
  const blockContext: AdminBlockContext = {
    ...context,
    blockId: block.block_id,
  };
  switch (block.type) {
    case "header":
      return (
        <h2 className="text-xl font-semibold tracking-tight">{block.text}</h2>
      );
    case "section":
      return (
        <div className="flex items-start justify-between gap-4">
          <p className="text-sm leading-relaxed whitespace-pre-line">
            {block.text}
          </p>
          {block.accessory && (
            <div className="shrink-0">
              <AdminElementView element={block.accessory} context={blockContext} />
            </div>
          )}
        </div>
      );
    case "divider":
      return <hr className="border-border" />;
    case "fields":
      return (
        <dl className="grid gap-3 sm:grid-cols-2">
          {block.fields.map((field, index) => (
            <div key={`${field.label}-${index}`} className="space-y-1">
              <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {field.label}
              </dt>
              <dd className="text-sm break-words">{field.value}</dd>
            </div>
          ))}
        </dl>
      );
    case "table":
      return (
        <AdminTableView
          block={block}
          context={blockContext as AdminTableContext}
        />
      );
    case "actions":
      return (
        <div className="flex flex-wrap items-center gap-2">
          {block.elements.map((element, index) => (
            <AdminElementView
              key={`${element.type}-${index}`}
              element={element}
              context={blockContext}
            />
          ))}
        </div>
      );
    case "stats":
      return (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {block.items.map((item, index) => (
            <Card key={`${item.label}-${index}`} className="gap-0 py-3">
              <CardContent className="space-y-1 px-4">
                <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {item.label}
                </p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {String(item.value)}
                </p>
                {item.description && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.description}
                  </p>
                )}
                {item.trend && (
                  <p
                    className={`mt-1 text-xs font-medium ${
                      item.trend === "up"
                        ? "text-emerald-700 dark:text-emerald-300"
                        : item.trend === "down"
                          ? "text-destructive"
                          : "text-muted-foreground"
                    }`}
                  >
                    {item.trend === "up"
                      ? "Trending up"
                      : item.trend === "down"
                        ? "Trending down"
                        : "Flat"}
                  </p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      );
    case "form":
      return (
        <Card>
          <CardContent>
            <AdminFormView
              block={block}
              disabled={context.disabled}
              onSubmit={(values) => context.onFormSubmit(block, values)}
            />
          </CardContent>
        </Card>
      );
    case "image":
      if (
        !isSafeBlockUrl(block.url) ||
        !block.url.startsWith("https://")
      ) {
        return (
          <p className="text-sm text-muted-foreground">
            This image uses an unsupported URL.
          </p>
        );
      }
      return (
        <figure className="space-y-1">
          <img
            src={block.url}
            alt={block.alt}
            title={block.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="max-h-96 w-auto rounded-lg border"
          />
          {block.title && (
            <figcaption className="text-xs text-muted-foreground">
              {block.title}
            </figcaption>
          )}
        </figure>
      );
    case "context":
      return (
        <p className="text-xs text-muted-foreground">{block.text}</p>
      );
    case "columns": {
      const gridClass =
        block.columns.length === 1
          ? "grid-cols-1"
          : block.columns.length === 2
            ? "grid-cols-1 md:grid-cols-2"
            : block.columns.length === 3
              ? "grid-cols-1 md:grid-cols-3"
              : "grid-cols-1 md:grid-cols-2 xl:grid-cols-4";
      return (
        <div className={`grid gap-4 ${gridClass}`}>
          {block.columns.map((column, index) => (
            <div key={index} className="space-y-3">
              <AdminBlocks blocks={column} context={context} />
            </div>
          ))}
        </div>
      );
    }
    case "chart":
      return (
        <Card>
          <CardContent>
            <AdminChartView config={block.config} />
          </CardContent>
        </Card>
      );
    case "banner": {
      const tone =
        block.variant === "error"
          ? "border-destructive/30 bg-destructive/5 text-destructive"
          : block.variant === "alert"
            ? "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200"
            : "border-border bg-muted/40";
      return (
        <Alert
          role="note"
          variant={block.variant === "error" ? "destructive" : "default"}
          className={`px-4 py-3 text-sm ${tone}`}
        >
          {block.title && (
            <AlertTitle className="font-medium">{block.title}</AlertTitle>
          )}
          {block.description && (
            <AlertDescription className="mt-1 whitespace-pre-line text-current">
              {block.description}
            </AlertDescription>
          )}
        </Alert>
      );
    }
    case "code":
      return (
        <pre className="overflow-x-auto rounded-lg border bg-muted/40 p-3 text-xs">
          <code>{block.code}</code>
        </pre>
      );
    case "tab":
      return <TabsView block={block} context={context} />;
    case "empty":
      return (
        <Card>
          <CardHeader>
            <CardTitle>{block.title}</CardTitle>
            {block.description && (
              <CardDescription>{block.description}</CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            {block.command_line && (
              <code className="block rounded bg-muted px-2 py-1 font-mono text-xs">
                {block.command_line}
              </code>
            )}
            {block.actions && block.actions.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {block.actions.map((element, index) => (
                  <AdminElementView
                    key={`${element.type}-${index}`}
                    element={element}
                    context={blockContext}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      );
    case "accordion":
      return (
        <Collapsible
          className="rounded-lg border p-3"
          defaultOpen={block.default_open === true}
        >
          <CollapsibleTrigger className="cursor-pointer text-sm font-medium select-none">
            {block.label}
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 pt-3">
            <AdminBlocks blocks={block.blocks} context={context} />
          </CollapsibleContent>
        </Collapsible>
      );
  }
}

export function AdminBlocks({
  blocks,
  context,
}: {
  blocks: AdminBlock[];
  context: AdminBlockContext;
}) {
  return (
    <div className="space-y-4">
      {blocks.map((block, index) => (
        <BlockView
          key={block.block_id ?? `${block.type}-${index}`}
          block={block}
          context={context}
        />
      ))}
    </div>
  );
}
