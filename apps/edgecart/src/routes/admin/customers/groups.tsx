import { useAdminRequest } from "@/hooks/use-admin-request";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  CustomerGroupDTO,
  CustomerGroupListResponse,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Pencil, Plus, Trash2, UsersRound } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type SyntheticEvent,
} from "react";
import useSWR from "swr";
import {
  CUSTOMER_GROUP_PAGE_SIZE,
  clampListOffset,
} from "./-customer-helpers";
import { CustomerGroupMembersDialog } from "./-customer-group-members-dialog";
import { ListPagination } from "./-list-pagination";

export const Route = createFileRoute("/admin/customers/groups")({
  head: () => ({ meta: [{ title: "Groups — EdgeCart" }] }),
  component: CustomerGroupsPage,
});

function CustomerGroupsPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminRequest();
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
    mutate: mutateGroups,
  } = useSWR<CustomerGroupListResponse>(
    currentStoreId
      ? [
          "admin-customer-groups",
          currentStoreId,
          debouncedQ,
          groupOffset,
        ]
      : null,
    () =>
      api!.customerGroups.list({
        limit: CUSTOMER_GROUP_PAGE_SIZE,
        offset: groupOffset,
        q: debouncedQ.trim() || undefined,
      }),
    { revalidateOnFocus: false }
  );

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
    if (busy || !window.confirm("Delete this customer group?")) return;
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
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
        >
          <Plus className="h-4 w-4" /> New group
        </button>
      </div>

      {(error || groupError) && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {error ?? adminErrorMessage(groupError)}
        </div>
      )}

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <UsersRound className="h-4 w-4" />
            <h2 className="text-base font-semibold">Groups</h2>
          </div>
          <input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="Search groups"
            aria-label="Search groups"
            className="h-8 w-56 rounded-md border bg-transparent px-2 text-sm"
          />
        </div>

        {!groupData ? (
          <div className="h-32 animate-pulse rounded-md bg-muted" />
        ) : groupData.customerGroups.length === 0 ? (
          <p className="text-sm text-muted-foreground">No groups yet.</p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Members</th>
                  <th className="px-3 py-2">Updated</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {groupData.customerGroups.map((group) => {
                  const editing = editingId === group.id;
                  const rowBusy = busy?.endsWith(group.id) ?? false;
                  return (
                    <tr key={group.id}>
                      <td className="px-3 py-2">
                        {editing ? (
                          <div className="flex items-center gap-2">
                            <input
                              value={editingName}
                              onChange={(event) =>
                                setEditingName(event.target.value)
                              }
                              aria-label={`New name for ${group.name}`}
                              className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-sm"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => void saveRename(group)}
                              disabled={busy !== null}
                              className="h-7 rounded-md border px-2 text-xs disabled:opacity-50"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null);
                                setEditingName("");
                              }}
                              disabled={busy !== null}
                              className="h-7 rounded-md border px-2 text-xs disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <span className="font-medium">{group.name}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {group.customersCount} member
                        {group.customersCount === 1 ? "" : "s"}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {new Date(group.updatedAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setManagingGroup(group)}
                            className="text-muted-foreground hover:text-foreground"
                            aria-label={`Manage members of ${group.name}`}
                            title="Members"
                          >
                            <UsersRound className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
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
                          </button>
                          <button
                            type="button"
                            disabled={rowBusy || busy !== null}
                            onClick={() => void removeGroup(group.id)}
                            className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                            aria-label={`Delete ${group.name}`}
                            title="Delete"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {groupData ? (
          <ListPagination
            count={groupData.count}
            offset={groupData.offset ?? groupOffset}
            limit={groupData.limit ?? CUSTOMER_GROUP_PAGE_SIZE}
            onOffsetChange={setGroupOffset}
            label="groups"
          />
        ) : null}
      </section>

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

function GroupCreateDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = name.length > 0;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  function requestClose() {
    if (saving) return;
    if (dirty && !window.confirm("Discard unsaved changes and close?")) {
      return;
    }
    onClose();
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    requestClose();
  }

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === dialogRef.current) {
      requestClose();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Group name is required.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onCreate(trimmedName);
      onClose();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={handleBackdropClick}
      className="m-auto max-h-[min(40rem,calc(100dvh-2rem))] w-[min(28rem,calc(100vw-2rem))] rounded-lg border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex flex-col">
        <div className="border-b p-5">
          <h2 id={titleId} className="text-base font-semibold">
            New group
          </h2>
        </div>
        <div className="space-y-3 p-5">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={120}
              autoFocus
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t p-4">
          <button
            type="button"
            onClick={requestClose}
            disabled={saving}
            className="h-8 rounded-md border px-3 text-sm disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="h-8 rounded-md border bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50"
          >
            {saving ? "Creating…" : "Create group"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
