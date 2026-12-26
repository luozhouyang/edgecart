import { GiftCardDetailDialog } from "@/components/admin/gift-cards/gift-card-detail-dialog";
import { IssueGiftCardDialog } from "@/components/admin/gift-cards/issue-gift-card-dialog";
import { ListPagination } from "@/components/admin/list-pagination";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useConfirm } from "@/components/common/confirm-dialog";
import { SelectField } from "@/components/common/select-field";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatDate } from "@/lib/admin/format-date";
import { formatMoney } from "@/lib/storefront/money";
import type { GiftCardDTO, GiftCardStatus } from "@edgecart/contract";
import { Gift, Plus, Slash } from "lucide-react";
import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/gift-cards/")({
  head: () => ({ meta: [{ title: "Gift cards — EdgeCart" }] }),
  component: GiftCardsPage,
});

const PAGE_SIZE = 20;


function GiftCardsPage() {
  const { currentStore, currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
  const statusFilterId = useId();
  const customerFilterId = useId();
  const [statusFilter, setStatusFilter] = useState<"" | GiftCardStatus>("");
  const [customerFilter, setCustomerFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const [issuing, setIssuing] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [disablingId, setDisablingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const {
    data,
    error: listError,
    refetch: mutate,
  } = useQuery<{ giftCards: GiftCardDTO[]; count: number }>({
    queryKey: [
      "admin-gift-cards",
      currentStoreId ?? "none",
      statusFilter,
      customerFilter,
      offset,
    ],
    queryFn: () =>
      api!.giftCards.list({
        status: statusFilter || undefined,
        customerId: customerFilter.trim() || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    enabled: Boolean(currentStoreId && api),
  });

  const currencies = currentStore?.supportedCurrencies ?? [];

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its gift cards.
      </div>
    );
  }

  async function disable(card: GiftCardDTO) {
    const confirmed = await confirm({
      title: `Disable the card ending ${card.codeLast4}?`,
      confirmLabel: "Disable",
      destructive: true,
    });
    if (!confirmed) {
      return;
    }
    setError(null);
    setDisablingId(card.id);
    try {
      await api!.giftCards.disable(card.id);
      await mutate();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setDisablingId(null);
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Gift cards</h1>
          <p className="text-sm text-muted-foreground">
            Issue stored-value cards and review their balance ledger. Codes are
            shown once; regenerating a code invalidates the old one immediately.
          </p>
        </div>
        <Button
          type="button"
          size="lg"
          onClick={() => setIssuing(true)}
        >
          <Plus className="h-4 w-4" /> Issue gift card
        </Button>
      </div>

      {(error || listError) && (
        <Alert variant="destructive">
          <AlertDescription>
            {error ?? adminErrorMessage(listError)}
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={statusFilterId} className="text-muted-foreground">
            Status
          </Label>
          <SelectField
            id={statusFilterId}
            value={statusFilter}
            onValueChange={(next) => {
              setStatusFilter(next as "" | GiftCardStatus);
              setOffset(0);
            }}
            options={[
              { value: "", label: "All" },
              { value: "active", label: "Active" },
              { value: "disabled", label: "Disabled" },
            ]}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={customerFilterId} className="text-muted-foreground">
            Customer ID
          </Label>
          <Input
            id={customerFilterId}
            value={customerFilter}
            onChange={(event) => {
              setCustomerFilter(event.target.value);
              setOffset(0);
            }}
            placeholder="cus_..."
            className="w-52"
          />
        </div>
      </div>

      <section>
        <Card className="gap-0 overflow-hidden">
          <CardHeader className="flex flex-row items-center gap-2 border-b px-5 py-4">
            <Gift className="h-4 w-4" />
            <CardTitle>
              <h2 className="text-base font-semibold">Issued cards</h2>
            </CardTitle>
            <span className="ml-auto text-sm text-muted-foreground">
              {data ? `${data.count} total` : ""}
            </span>
          </CardHeader>
          <CardContent className="p-0">
            {!data ? (
              <div className="h-40 animate-pulse bg-muted" />
            ) : data.giftCards.length === 0 ? (
              <p className="p-5 text-sm text-muted-foreground">
                No gift cards match this filter.
              </p>
            ) : (
              <Table>
                <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <TableRow>
                    <TableHead className="px-3 py-2">Code</TableHead>
                    <TableHead className="px-3 py-2">Status</TableHead>
                    <TableHead className="px-3 py-2">Balance</TableHead>
                    <TableHead className="px-3 py-2">Initial</TableHead>
                    <TableHead className="px-3 py-2">Customer</TableHead>
                    <TableHead className="px-3 py-2">Expires</TableHead>
                    <TableHead className="px-3 py-2" />
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y">
                  {data.giftCards.map((card) => (
                    <TableRow key={card.id}>
                      <TableCell className="px-3 py-2 font-mono">
                        •••• {card.codeLast4}
                      </TableCell>
                      <TableCell className="px-3 py-2">
                        <Badge
                          variant={
                            card.status === "active" ? "secondary" : "outline"
                          }
                          className={
                            card.status === "active"
                              ? "bg-emerald-100 text-emerald-900"
                              : "text-muted-foreground"
                          }
                        >
                          {card.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="px-3 py-2">
                        {formatMoney(card.balance, card.currencyCode)}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {formatMoney(card.initialAmount, card.currencyCode)}
                      </TableCell>
                      <TableCell className="px-3 py-2 font-mono text-xs text-muted-foreground">
                        {card.customerId ?? "—"}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-muted-foreground">
                        {formatDate(card.expiresAt)}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-right">
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          onClick={() => setDetailId(card.id)}
                        >
                          Open
                        </Button>
                        {card.status === "active" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => void disable(card)}
                            disabled={disablingId === card.id}
                            className="ml-3 text-muted-foreground hover:text-destructive"
                            aria-label={`Disable card ending ${card.codeLast4}`}
                          >
                            <Slash className="h-4 w-4" />
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}

            <ListPagination
              count={data?.count ?? 0}
              limit={PAGE_SIZE}
              offset={offset}
              onOffsetChange={setOffset}
              className="border-t px-3 py-2"
            />
          </CardContent>
        </Card>
      </section>

      {issuing ? (
        <IssueGiftCardDialog
          api={api!}
          currencies={currencies}
          onClose={() => setIssuing(false)}
          onIssued={mutate}
        />
      ) : null}

      {detailId ? (
        <GiftCardDetailDialog
          api={api!}
          giftCardId={detailId}
          onClose={() => setDetailId(null)}
          onChanged={mutate}
        />
      ) : null}
    </div>
  );
}
