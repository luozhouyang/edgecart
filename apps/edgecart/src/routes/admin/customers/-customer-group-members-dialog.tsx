import { Button } from "@/components/ui/button";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { adminErrorMessage } from "@/lib/admin/api";
import type { AdminApi } from "@edgecart/admin-api";
import type { CustomerDTO, CustomerGroupDTO } from "@edgecart/contract";
import { Loader2, UserMinus, UserPlus, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import {
  customerDisplayName,
  GROUP_MEMBER_PICKER_PAGE_SIZE,
} from "./-customer-helpers";
import { ListPagination } from "./-list-pagination";

export function CustomerGroupMembersDialog({
  group,
  storeId,
  api,
  onClose,
  onChanged,
}: {
  group: CustomerGroupDTO;
  storeId: string;
  api: AdminApi;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, CustomerDTO | null>>(
    {}
  );
  const [pickerQuery, setPickerQuery] = useState("");
  const debouncedPickerQuery = useDebouncedValue(pickerQuery);
  const [pickerOffset, setPickerOffset] = useState(0);

  const {
    data: memberData,
    error: membersError,
    isLoading: membersLoading,
    mutate: mutateMembers,
  } = useSWR<{ customerIds: string[]; count: number }>(
    ["admin-customer-group-members", storeId, group.id],
    () => api.customerGroups.members.list(group.id),
    { revalidateOnFocus: false }
  );

  const memberIds = useMemo(
    () => memberData?.customerIds ?? [],
    [memberData]
  );
  const memberIdSet = useMemo(() => new Set(memberIds), [memberIds]);
  const memberKey = memberIds.join(",");

  useEffect(() => {
    setPickerOffset(0);
  }, [debouncedPickerQuery]);

  useEffect(() => {
    const missing = memberIds.filter(
      (id) => !Object.prototype.hasOwnProperty.call(details, id)
    );
    if (missing.length === 0) {
      return;
    }
    let cancelled = false;
    void Promise.allSettled(missing.map((id) => api.customers.get(id))).then(
      (results) => {
        if (cancelled) {
          return;
        }
        setDetails((previous) => {
          const next = { ...previous };
          results.forEach((result, index) => {
            const id = missing[index]!;
            next[id] = result.status === "fulfilled" ? result.value : null;
          });
          return next;
        });
      }
    );
    return () => {
      cancelled = true;
    };
    // memberKey captures the member id list; details is intentionally read as
    // the latest cache when the list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, memberKey]);

  const {
    data: pickerData,
    error: pickerError,
    isLoading: pickerLoading,
  } = useSWR(
    [
      "admin-group-member-picker",
      storeId,
      group.id,
      debouncedPickerQuery,
      pickerOffset,
    ],
    () =>
      api.customers.list({
        limit: GROUP_MEMBER_PICKER_PAGE_SIZE,
        offset: pickerOffset,
        q: debouncedPickerQuery.trim() || undefined,
      }),
    { revalidateOnFocus: false }
  );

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

  const displayError =
    error ??
    (membersError
      ? adminErrorMessage(membersError)
      : pickerError
        ? adminErrorMessage(pickerError)
        : null);

  function requestClose() {
    if (pendingAction) {
      setError(
        "Membership changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    onClose();
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    requestClose();
  }

  async function addMember(customer: CustomerDTO) {
    if (pendingAction) {
      return;
    }
    setError(null);
    setPendingAction(`add:${customer.id}`);
    try {
      await api.customerGroups.members.add(group.id, { add: [customer.id] });
      setDetails((previous) => ({ ...previous, [customer.id]: customer }));
      await Promise.all([mutateMembers(), onChanged()]);
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setPendingAction(null);
    }
  }

  async function removeMember(customerId: string) {
    if (pendingAction) {
      return;
    }
    setError(null);
    setPendingAction(`remove:${customerId}`);
    try {
      await api.customerGroups.members.remove(group.id, [customerId]);
      await Promise.all([mutateMembers(), onChanged()]);
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setPendingAction(null);
    }
  }

  const memberCount = memberData?.count ?? group.customersCount;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          requestClose();
        }
      }}
      className="m-auto max-h-[min(46rem,calc(100dvh-2rem))] w-[min(42rem,calc(100vw-2rem))] rounded-lg border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <div className="flex max-h-[inherit] flex-col">
        <div className="flex items-start justify-between gap-3 border-b p-5">
          <div>
            <h2 id={titleId} className="text-lg font-semibold">
              Manage group members
            </h2>
            <p className="text-sm text-muted-foreground">
              {group.name} · {memberCount} member
              {memberCount === 1 ? "" : "s"}
            </p>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close member dialog"
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {displayError ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
            >
              {displayError}
            </div>
          ) : null}

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Members</h3>
            {membersLoading && !memberData ? (
              <div className="h-20 animate-pulse rounded-md bg-muted" />
            ) : memberIds.length === 0 ? (
              <p className="rounded-md border p-3 text-sm text-muted-foreground">
                No customers in this group yet. Add customers below.
              </p>
            ) : (
              <ul className="divide-y rounded-md border">
                {memberIds.map((customerId) => {
                  const customer = details[customerId];
                  const removing = pendingAction === `remove:${customerId}`;
                  return (
                    <li
                      key={customerId}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">
                          {customer
                            ? customerDisplayName(customer)
                            : customerId}
                        </p>
                        {customer?.email ? (
                          <p className="truncate text-xs text-muted-foreground">
                            {customer.email}
                          </p>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeMember(customerId)}
                        disabled={Boolean(pendingAction)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                        aria-label={`Remove ${
                          customer ? customerDisplayName(customer) : customerId
                        } from ${group.name}`}
                      >
                        {removing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <UserMinus className="h-3.5 w-3.5" />
                        )}
                        Remove
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Add customers</h3>
            <input
              value={pickerQuery}
              onChange={(event) => setPickerQuery(event.target.value)}
              placeholder="Search customers by email or name"
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            />
            {pickerLoading && !pickerData ? (
              <div className="h-24 animate-pulse rounded-md bg-muted" />
            ) : pickerData && pickerData.customers.length === 0 ? (
              <p className="rounded-md border p-3 text-sm text-muted-foreground">
                No matching customers.
              </p>
            ) : pickerData ? (
              <>
                <ul className="divide-y rounded-md border">
                  {pickerData.customers.map((customer) => {
                    const isMember = memberIdSet.has(customer.id);
                    const adding = pendingAction === `add:${customer.id}`;
                    return (
                      <li
                        key={customer.id}
                        className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium">
                            {customerDisplayName(customer)}
                          </p>
                          {customer.email ? (
                            <p className="truncate text-xs text-muted-foreground">
                              {customer.email}
                            </p>
                          ) : null}
                        </div>
                        {isMember ? (
                          <span className="text-xs text-muted-foreground">
                            Member
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => addMember(customer)}
                            disabled={Boolean(pendingAction)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs disabled:opacity-40"
                            aria-label={`Add ${customerDisplayName(customer)} to ${group.name}`}
                          >
                            {adding ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <UserPlus className="h-3.5 w-3.5" />
                            )}
                            Add
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <ListPagination
                  count={pickerData.count}
                  offset={pickerData.offset ?? pickerOffset}
                  limit={pickerData.limit ?? GROUP_MEMBER_PICKER_PAGE_SIZE}
                  onOffsetChange={setPickerOffset}
                  label="customers"
                />
              </>
            ) : null}
          </section>
        </div>

        <div className="flex justify-end border-t p-5">
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
            disabled={Boolean(pendingAction)}
          >
            Done
          </Button>
        </div>
      </div>
    </dialog>
  );
}
