import { ListPagination } from "@/components/admin/list-pagination";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
import {
  MetafieldDefinitionDialog,
  OWNER_TYPE_LABELS,
  TYPE_LABELS,
  supportsStorefrontPublic,
} from "@/components/admin/settings/metafield-definition-drawer";
import { useConfirm } from "@/components/common/confirm-dialog";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore } from "@/hooks/use-stores";
import { AdminApiError, adminErrorMessage } from "@/lib/admin/api";
import {
  METAFIELD_OWNER_TYPES,
  type MetafieldDefinitionDTO,
  type MetafieldDefinitionListResponse,
  type MetafieldOwnerType,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

const OWNER_TYPE_DESCRIPTIONS: Record<MetafieldOwnerType, string> = {
  product: "Custom fields attached to products.",
  product_variant: "Custom fields attached to individual variants.",
  collection: "Custom fields attached to collections.",
  category: "Custom fields attached to categories.",
  customer: "Custom fields attached to customer records.",
  order: "Custom fields attached to orders.",
  store: "Custom fields attached to the store itself.",
};


const DEFINITIONS_PAGE_SIZE = 100;

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}


function CustomDataSettingsPage() {
  const { currentStoreId, currentRole } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
  const [dialog, setDialog] = useState<
    | { mode: "create" }
    | { mode: "edit"; definition: MetafieldDefinitionDTO }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    setOffset(0);
  }, [currentStoreId]);

  const {
    data,
    error: loadError,
    refetch: mutate,
  } = useQuery<MetafieldDefinitionListResponse>({
    queryKey: [
      "admin-metafield-definitions",
      currentStoreId ?? "none",
      offset,
    ],
    queryFn: () =>
      api!.metafields.listDefinitions({
        limit: DEFINITIONS_PAGE_SIZE,
        offset,
        order: "name",
      }),
    enabled: Boolean(currentStoreId && api),
  });

  useEffect(() => {
    if (!data || offset === 0 || offset < data.count) {
      return;
    }
    setOffset(
      Math.floor(
        Math.max(0, data.count - 1) / DEFINITIONS_PAGE_SIZE
      ) * DEFINITIONS_PAGE_SIZE
    );
  }, [data, offset]);

  const canEdit = currentRole === "owner" || currentRole === "admin";
  const definitions = data?.metafieldDefinitions ?? [];
  const groups = METAFIELD_OWNER_TYPES.map((ownerType) => ({
    ownerType,
    items: definitions.filter(
      (definition) => definition.ownerType === ownerType
    ),
  })).filter((group) => group.items.length > 0);

  async function handleDelete(definition: MetafieldDefinitionDTO) {
    if (!api || busyId) {
      return;
    }
    const hasValues = definition.valueCount > 0;
    const prompt = hasValues
      ? `"${definition.name}" has ${definition.valueCount} stored value(s). Delete the definition and all of its values?`
      : `Delete the "${definition.name}" definition?`;
    const confirmed = await confirm({
      title: "Delete definition?",
      description: prompt,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) {
      return;
    }

    setError(null);
    setBusyId(definition.id);
    try {
      await api.metafields.deleteDefinition(
        definition.id,
        hasValues ? { force: true } : undefined
      );
      await mutate();
    } catch (cause) {
      if (
        !hasValues &&
        cause instanceof AdminApiError &&
        cause.status === 409
      ) {
        const confirmed = await confirm({
          title: "Delete definition?",
          description: `"${definition.name}" now has stored values. Delete it and all values anyway?`,
          confirmLabel: "Delete",
          destructive: true,
        });
        if (confirmed) {
          try {
            await api.metafields.deleteDefinition(definition.id, {
              force: true,
            });
            await mutate();
            return;
          } catch (forceCause) {
            setError(adminErrorMessage(forceCause));
            return;
          }
        }
      }
      setError(adminErrorMessage(cause));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-8">
      <SettingsBackLink />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Custom data</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Define typed metafields for products, variants, collections,
            categories, customers, orders and the store. Public definitions can
            be exposed to the storefront.
          </p>
        </div>
        {canEdit ? (
          <Button
            type="button"
            onClick={() => {
              setDialog({ mode: "create" });
            }}
          >
            <Plus className="h-4 w-4" /> New definition
          </Button>
        ) : null}
      </div>

      {!canEdit ? (
        <Card>
          <CardContent className="p-4 text-sm text-muted-foreground">
            You can view metafield definitions, but only the store owner or an
            admin can change them.
          </CardContent>
        </Card>
      ) : null}

      {error ? <Alert variant="destructive">{error}</Alert> : null}

      {loadError ? (
        <Alert variant="destructive">{adminErrorMessage(loadError)}</Alert>
      ) : null}

      {!data && !loadError ? (
        <div className="h-40 animate-pulse rounded-lg bg-muted" />
      ) : data && groups.length === 0 ? (
        <Card>
          <CardContent className="p-5 text-sm text-muted-foreground">
            No metafield definitions yet. Create one to add typed custom data
            to your resources.
          </CardContent>
        </Card>
      ) : (
        groups.map((group) => (
          <Card key={group.ownerType}>
            <CardHeader>
              <CardTitle>{OWNER_TYPE_LABELS[group.ownerType]}</CardTitle>
              <CardDescription>
                {OWNER_TYPE_DESCRIPTIONS[group.ownerType]}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="rounded-lg border">
                <Table className="text-sm">
                  <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <TableRow>
                      <TableHead className="px-3 py-2 font-medium">Name</TableHead>
                      <TableHead className="px-3 py-2 font-medium">Key</TableHead>
                      <TableHead className="px-3 py-2 font-medium">Type</TableHead>
                      <TableHead className="px-3 py-2 font-medium">Visibility</TableHead>
                      <TableHead className="px-3 py-2 font-medium">Values</TableHead>
                      <TableHead className="px-3 py-2 font-medium">Updated</TableHead>
                      {canEdit ? <TableHead className="px-3 py-2" /> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody className="divide-y">
                    {group.items.map((definition) => {
                      const effectiveVisibility = supportsStorefrontPublic(
                        definition.ownerType
                      )
                        ? definition.storefrontVisibility
                        : "none";
                      return (
                      <TableRow key={definition.id}>
                        <TableCell className="px-3 py-2">
                          <div className="font-medium">{definition.name}</div>
                          {definition.description ? (
                            <div className="max-w-xs truncate text-xs text-muted-foreground">
                              {definition.description}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="px-3 py-2 font-mono text-xs">
                          {definition.namespace}.{definition.key}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-muted-foreground">
                          {TYPE_LABELS[definition.type]}
                        </TableCell>
                        <TableCell className="px-3 py-2">
                          <Badge
                            variant="outline"
                            className={
                              effectiveVisibility === "public"
                                ? "h-auto bg-emerald-100 py-0.5 text-emerald-900"
                                : "h-auto bg-muted py-0.5 text-muted-foreground"
                            }
                          >
                            {effectiveVisibility}
                          </Badge>
                        </TableCell>
                        <TableCell className="px-3 py-2 text-muted-foreground">
                          {definition.valueCount}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-muted-foreground">
                          {formatDate(definition.updatedAt)}
                        </TableCell>
                        {canEdit ? (
                          <TableCell className="px-3 py-2 text-right">
                            <span className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                onClick={() => {
                                  setDialog({
                                    mode: "edit",
                                    definition,
                                  });
                                }}
                                className="text-muted-foreground hover:text-foreground"
                                aria-label={`Edit ${definition.name}`}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                onClick={() => {
                                  void handleDelete(definition);
                                }}
                                disabled={busyId === definition.id}
                                className="text-muted-foreground hover:text-destructive"
                                aria-label={`Delete ${definition.name}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </span>
                          </TableCell>
                        ) : null}
                      </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        ))
      )}

      {data ? (
        <ListPagination
          count={data.count}
          limit={data.limit ?? DEFINITIONS_PAGE_SIZE}
          offset={data.offset ?? offset}
          onOffsetChange={setOffset}
        />
      ) : null}

      {dialog && api ? (
        <MetafieldDefinitionDialog
          key={
            dialog.mode === "edit"
              ? `edit-${dialog.definition.id}`
              : "create"
          }
          api={api}
          definition={dialog.mode === "edit" ? dialog.definition : null}
          onClose={() => {
            setDialog(null);
          }}
          onSaved={async () => {
            await mutate();
          }}
        />
      ) : null}
    </div>
  );
}

export const Route = createFileRoute("/admin/settings/custom-data")({
  head: () => ({ meta: [{ title: "Custom data — EdgeCart" }] }),
  component: CustomDataSettingsPage,
});
