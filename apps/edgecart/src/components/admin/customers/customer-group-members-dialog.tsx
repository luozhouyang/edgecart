import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ListPagination } from "@/components/admin/list-pagination";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { adminErrorMessage } from "@/lib/admin/api";
import type { AdminApi } from "@edgecart/admin-api";
import type { CustomerDTO, CustomerGroupDTO } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Loader2, UserMinus, UserPlus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  customerDisplayName,
  GROUP_MEMBER_PICKER_PAGE_SIZE,
} from "@/lib/admin/customer-helpers";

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
    refetch: mutateMembers,
  } = useQuery<{ customerIds: string[]; count: number }>({
    queryKey: ["admin-customer-group-members", storeId, group.id],
    queryFn: () => api.customerGroups.members.list(group.id),
  });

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
  } = useQuery({
    queryKey: [
      "admin-group-member-picker",
      storeId,
      group.id,
      debouncedPickerQuery,
      pickerOffset,
    ],
    queryFn: () =>
      api.customers.list({
        limit: GROUP_MEMBER_PICKER_PAGE_SIZE,
        offset: pickerOffset,
        q: debouncedPickerQuery.trim() || undefined,
      }),
  });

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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          requestClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[min(46rem,calc(100dvh-2rem))] w-[min(42rem,calc(100vw-2rem))] max-w-[min(42rem,calc(100vw-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(42rem,calc(100vw-2rem))]"
      >
        <DialogHeader className="flex-row items-start justify-between gap-3 space-y-0 border-b p-5 text-left">
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">
              Manage group members
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {group.name} · {memberCount} member
              {memberCount === 1 ? "" : "s"}
            </DialogDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={requestClose}
            aria-label="Close member dialog"
          >
            <X className="h-4 w-4" />
          </Button>
        </DialogHeader>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {displayError ? (
            <Alert variant="destructive">
              <AlertDescription>{displayError}</AlertDescription>
            </Alert>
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
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => removeMember(customerId)}
                        disabled={Boolean(pendingAction)}
                        className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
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
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Add customers</h3>
            <Input
              value={pickerQuery}
              onChange={(event) => setPickerQuery(event.target.value)}
              placeholder="Search customers by email or name"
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
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => addMember(customer)}
                            disabled={Boolean(pendingAction)}
                            className="h-7 gap-1 px-2 text-xs"
                            aria-label={`Add ${customerDisplayName(customer)} to ${group.name}`}
                          >
                            {adding ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <UserPlus className="h-3.5 w-3.5" />
                            )}
                            Add
                          </Button>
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
                />
              </>
            ) : null}
          </section>
        </div>

        <DialogFooter className="mx-0 mb-0 justify-end rounded-none border-t bg-transparent p-5">
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
            disabled={Boolean(pendingAction)}
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
