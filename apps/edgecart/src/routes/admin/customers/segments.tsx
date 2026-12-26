import { SegmentDialog } from "@/components/admin/customers/segment-dialog";
import { ListPagination } from "@/components/admin/list-pagination";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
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
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { summarizeRules } from "@/lib/admin/customer-segment-editor";
import type {
  CustomerSegmentDTO,
  CustomerSegmentListResponse,
  CustomerSegmentMembersResult,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Filter, Pencil, Plus, Trash2, Users } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";

const SEGMENT_PAGE_SIZE = 100;
const MEMBER_PAGE_SIZE = 10;

export const Route = createFileRoute("/admin/customers/segments")({
  head: () => ({ meta: [{ title: "Customer segments — EdgeCart" }] }),
  component: CustomerSegmentsPage,
});

function CustomerSegmentsPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
  const [segmentOffset, setSegmentOffset] = useState(0);
  const {
    data: segmentData,
    error: segmentError,
    mutate: mutateSegments,
  } = useSWR<CustomerSegmentListResponse>(
    currentStoreId
      ? ["admin-customer-segments", currentStoreId, segmentOffset]
      : null,
    () => {
      if (!api) {
        throw new Error("Select a store before loading customer segments.");
      }
      return api.customerSegments.list({
        limit: SEGMENT_PAGE_SIZE,
        offset: segmentOffset,
      });
    },
    { revalidateOnFocus: false }
  );

  const [dialogState, setDialogState] = useState<{
    segment: CustomerSegmentDTO | null;
  } | null>(null);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    null
  );
  const [memberOffset, setMemberOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const selectedSegment =
    segmentData?.customerSegments.find(
      (segment) => segment.id === selectedSegmentId
    ) ?? null;

  const {
    data: memberData,
    error: memberError,
    mutate: mutateMembers,
  } = useSWR<CustomerSegmentMembersResult>(
    currentStoreId && selectedSegment
      ? [
          "admin-customer-segment-members",
          currentStoreId,
          selectedSegment.id,
          memberOffset,
        ]
      : null,
    () => {
      if (!api || !selectedSegmentId) {
        throw new Error("Select a customer segment before loading members.");
      }
      return api.customerSegments.members.list(selectedSegmentId, {
        limit: MEMBER_PAGE_SIZE,
        offset: memberOffset,
      });
    },
    { revalidateOnFocus: false }
  );

  useEffect(() => {
    setSelectedSegmentId(null);
    setSegmentOffset(0);
    setMemberOffset(0);
    setDialogState(null);
    setError(null);
  }, [currentStoreId]);

  useEffect(() => {
    if (!segmentData || segmentOffset === 0 || segmentOffset < segmentData.count) {
      return;
    }
    setSegmentOffset(
      Math.floor(
        Math.max(0, segmentData.count - 1) / SEGMENT_PAGE_SIZE
      ) * SEGMENT_PAGE_SIZE
    );
  }, [segmentData, segmentOffset]);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its customer segments.
      </div>
    );
  }

  async function removeSegment(id: string) {
    const confirmed = await confirm({
      title: "Delete this customer segment?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    setError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.customerSegments.delete(id);
      if (selectedSegmentId === id) {
        setSelectedSegmentId(null);
        setMemberOffset(0);
      }
      await mutateSegments();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  function selectMembers(segment: CustomerSegmentDTO) {
    setSelectedSegmentId(segment.id);
    setMemberOffset(0);
  }

  const memberLimit = memberData?.limit ?? MEMBER_PAGE_SIZE;
  const memberCount = memberData?.count ?? 0;
  const memberCurrentOffset = memberData?.offset ?? memberOffset;

  return (
    <div className="space-y-6 p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Customer segments</h1>
          <p className="text-sm text-muted-foreground">
            Dynamic customer segments built from rule trees. Segments can target
            promotions via the <code>customer.segment_id</code> rule.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => setDialogState({ segment: null })}
        >
          <Plus className="h-4 w-4" /> New segment
        </Button>
      </div>

      {(error || segmentError || memberError) && (
        <Alert variant="destructive">
          <AlertDescription>
            {error ?? adminErrorMessage(segmentError ?? memberError)}
          </AlertDescription>
        </Alert>
      )}

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b px-5 py-3">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Filter className="h-4 w-4" />
            <h2 className="text-base font-semibold">Segments</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 p-5">

        {!segmentData ? (
          <div className="h-32 animate-pulse rounded-md bg-muted" />
        ) : segmentData.customerSegments.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No customer segments yet.
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <Table>
              <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-3 py-2">Name</TableHead>
                  <TableHead className="px-3 py-2">Rules</TableHead>
                  <TableHead className="px-3 py-2">Description</TableHead>
                  <TableHead className="px-3 py-2" />
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y">
                {segmentData.customerSegments.map((segment) => (
                  <TableRow key={segment.id}>
                    <TableCell className="px-3 py-2 font-medium">
                      {segment.name}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-muted-foreground">
                      {summarizeRules(segment.rules)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-muted-foreground">
                      {segment.description ?? "—"}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => selectMembers(segment)}
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`View members of ${segment.name}`}
                          title="Members"
                        >
                          <Users className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setDialogState({ segment })}
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`Edit ${segment.name}`}
                          title="Edit"
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => void removeSegment(segment.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${segment.name}`}
                          title="Delete"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {segmentData ? (
          <ListPagination
            className="text-xs"
            count={segmentData.count}
            limit={segmentData.limit ?? SEGMENT_PAGE_SIZE}
            offset={segmentData.offset ?? segmentOffset}
            onOffsetChange={setSegmentOffset}
          />
        ) : null}
        </CardContent>
      </Card>

      {selectedSegment ? (
        <section>
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b px-5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base font-semibold">
                  <Users className="h-4 w-4" />
                  <h2 className="text-base font-semibold">
                    Members of {selectedSegment.name}
                  </h2>
                </CardTitle>
                <span className="text-sm text-muted-foreground">
                  {memberCount} member{memberCount === 1 ? "" : "s"}
                </span>
              </div>
            </CardHeader>
            <CardContent className="space-y-4 p-5">

          {!memberData ? (
            <div className="h-24 animate-pulse rounded-md bg-muted" />
          ) : memberData.customers.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No customers match this segment.
            </p>
          ) : (
            <div className="overflow-hidden rounded-md border">
              <Table>
                <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <TableRow>
                    <TableHead className="px-3 py-2">Customer</TableHead>
                    <TableHead className="px-3 py-2">Email</TableHead>
                    <TableHead className="px-3 py-2">Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y">
                  {memberData.customers.map((customer) => (
                    <TableRow key={customer.id}>
                      <TableCell className="px-3 py-2 font-medium">
                        {[customer.firstName, customer.lastName]
                          .filter(Boolean)
                          .join(" ") || "—"}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {customer.email ?? "—"}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {new Date(customer.createdAt).toLocaleDateString()}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {memberData ? (
            <ListPagination
              count={memberCount}
              limit={memberLimit}
              offset={memberCurrentOffset}
              onOffsetChange={setMemberOffset}
            />
          ) : null}
            </CardContent>
          </Card>
        </section>
      ) : null}

      {dialogState && api ? (
        <SegmentDialog
          key={dialogState.segment?.id ?? "new"}
          segment={dialogState.segment}
          onClose={() => setDialogState(null)}
          onSaved={async () => {
            await mutateSegments();
            await mutateMembers();
          }}
        />
      ) : null}
    </div>
  );
}
