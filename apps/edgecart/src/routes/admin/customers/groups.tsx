import { CustomerGroupMembersDialog } from "@/components/admin/customers/customer-group-members-dialog";
import { GroupCreateDialog } from "@/components/admin/customers/group-create-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ListPagination } from "@/components/admin/list-pagination";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  CustomerGroupDTO,
  CustomerGroupListResponse,
} from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, UsersRound } from "lucide-react";
import { useEffect, useState } from "react";
import {
  CUSTOMER_GROUP_PAGE_SIZE,
  clampListOffset,
} from "@/lib/admin/customer-helpers";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/customers/groups")({
  head: () => ({ meta: [{ title: "Groups — EdgeCart" }] }),
  component: CustomerGroupsPage,
});

function CustomerGroupsPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
  const [q, setQ] = useState("");
  const debouncedQ = useDebouncedValue(q);
  const [groupOffset, setGroupOffset] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [managingGroup, setManagingGroup] = useState<CustomerGroupDTO | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const {
    data: groupData,
    error: groupError,
    refetch: mutateGroups,
  } = useQuery<CustomerGroupListResponse>({
    queryKey: [
      "admin-customer-groups",
      currentStoreId ?? "none",
      debouncedQ,
      groupOffset,
    ],
    queryFn: () =>
      api!.customerGroups.list({
        limit: CUSTOMER_GROUP_PAGE_SIZE,
        offset: groupOffset,
        q: debouncedQ.trim() || undefined,
      }),
    enabled: Boolean(currentStoreId && api),
  });

  useEffect(() => {
    setGroupOffset(0);
  }, [debouncedQ, currentStoreId]);

  useEffect(() => {
    if (!groupData) return;
    const clamped = clampListOffset(
      groupOffset,
      CUSTOMER_GROUP_PAGE_SIZE,
      groupData.count
    );
    if (clamped !== groupOffset) {
      setGroupOffset(clamped);
    }
  }, [groupData, groupOffset]);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its groups.
      </div>
    );
  }

  async function saveRename(group: CustomerGroupDTO) {
    const name = editingName.trim();
    if (!name || busy) return;
    setError(null);
    setBusy(`rename:${group.id}`);
    try {
      await api!.customerGroups.update(group.id, { name });
      setEditingId(null);
      setEditingName("");
      await mutateGroups();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function removeGroup(id: string) {
    if (busy) return;
    const confirmed = await confirm({
      title: "Delete this customer group?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    setError(null);
    setBusy(`delete:${id}`);
    try {
      await api!.customerGroups.delete(id);
      await mutateGroups();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Groups</h1>
          <p className="text-sm text-muted-foreground">
            Static groups for manually managed customers. Dynamic rule-based
            audiences live in Segments.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4" /> New group
        </Button>
      </div>

      {(error || groupError) && (
        <Alert variant="destructive">
          <AlertDescription>
            {error ?? adminErrorMessage(groupError)}
          </AlertDescription>
        </Alert>
      )}

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <UsersRound className="h-4 w-4" />
              <h2 className="text-base font-semibold">Groups</h2>
            </CardTitle>
            <Input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Search groups"
              aria-label="Search groups"
              className="w-56"
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-4 p-5">

        {!groupData ? (
          <div className="h-32 animate-pulse rounded-md bg-muted" />
        ) : groupData.customerGroups.length === 0 ? (
          <p className="text-sm text-muted-foreground">No groups yet.</p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <Table>
              <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-3 py-2">Name</TableHead>
                  <TableHead className="px-3 py-2">Members</TableHead>
                  <TableHead className="px-3 py-2">Updated</TableHead>
                  <TableHead className="px-3 py-2" />
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y">
                {groupData.customerGroups.map((group) => {
                  const editing = editingId === group.id;
                  const rowBusy = busy?.endsWith(group.id) ?? false;
                  return (
                    <TableRow key={group.id}>
                      <TableCell className="px-3 py-2">
                        {editing ? (
                          <div className="flex items-center gap-2">
                            <Input
                              value={editingName}
                              onChange={(event) =>
                                setEditingName(event.target.value)
                              }
                              aria-label={`New name for ${group.name}`}
                              className="min-w-0 flex-1"
                              autoFocus
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void saveRename(group)}
                              disabled={busy !== null}
                            >
                              Save
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setEditingId(null);
                                setEditingName("");
                              }}
                              disabled={busy !== null}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <span className="font-medium">{group.name}</span>
                        )}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {group.customersCount} member
                        {group.customersCount === 1 ? "" : "s"}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-xs text-muted-foreground">
                        {new Date(group.updatedAt).toLocaleString()}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-right">
                        <span className="inline-flex items-center gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => setManagingGroup(group)}
                            className="text-muted-foreground hover:text-foreground"
                            aria-label={`Manage members of ${group.name}`}
                            title="Members"
                          >
                            <UsersRound className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            disabled={editing || rowBusy || busy !== null}
                            onClick={() => {
                              setEditingId(group.id);
                              setEditingName(group.name);
                            }}
                            className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                            aria-label={`Rename ${group.name}`}
                            title="Rename"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            disabled={rowBusy || busy !== null}
                            onClick={() => void removeGroup(group.id)}
                            className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                            aria-label={`Delete ${group.name}`}
                            title="Delete"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}

        {groupData ? (
          <ListPagination
            count={groupData.count}
            offset={groupData.offset ?? groupOffset}
            limit={groupData.limit ?? CUSTOMER_GROUP_PAGE_SIZE}
            onOffsetChange={setGroupOffset}
          />
        ) : null}
        </CardContent>
      </Card>

      {creating && api ? (
        <GroupCreateDialog
          onClose={() => setCreating(false)}
          onCreate={async (name) => {
            await api.customerGroups.create({ name });
            setGroupOffset(0);
            await mutateGroups();
          }}
        />
      ) : null}

      {managingGroup ? (
        <CustomerGroupMembersDialog
          key={managingGroup.id}
          group={managingGroup}
          storeId={currentStoreId}
          api={api!}
          onClose={() => setManagingGroup(null)}
          onChanged={() => mutateGroups()}
        />
      ) : null}
    </div>
  );
}
