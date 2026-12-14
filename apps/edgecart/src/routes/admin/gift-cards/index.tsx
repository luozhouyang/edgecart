import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney, majorToMinor } from "@/lib/storefront/money";
import type { AdminApi } from "@edgecart/admin-api";
import type {
  GiftCardDetailDTO,
  GiftCardDTO,
  GiftCardIssuedDTO,
  GiftCardStatus,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Copy, Eye, Gift, Plus, RefreshCw, Slash } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/gift-cards/")({
  head: () => ({ meta: [{ title: "Gift cards — EdgeCart" }] }),
  component: GiftCardsPage,
});

function formatDate(value: string | null): string {
  if (!value) {
    return "—";
  }
  return new Date(value).toLocaleDateString();
}

function GiftCardsPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminRequest();
  const [statusFilter, setStatusFilter] = useState<"" | GiftCardStatus>("");
  const [customerFilter, setCustomerFilter] = useState("");
  const [issuing, setIssuing] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [disablingId, setDisablingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const {
    data,
    error: listError,
    mutate,
  } = useSWR<{ giftCards: GiftCardDTO[]; count: number }>(
    currentStoreId
      ? ["admin-gift-cards", currentStoreId, statusFilter, customerFilter]
      : null,
    () =>
      api!.giftCards.list({
        status: statusFilter || undefined,
        customerId: customerFilter.trim() || undefined,
        limit: 50,
      }),
    { revalidateOnFocus: false }
  );

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its gift cards.
      </div>
    );
  }

  async function disable(card: GiftCardDTO) {
    if (!window.confirm(`Disable the card ending ${card.codeLast4}?`)) {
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
        <button
          type="button"
          onClick={() => setIssuing(true)}
          className="inline-flex h-9 items-center gap-1 rounded-md border bg-foreground px-3 text-sm text-background"
        >
          <Plus className="h-4 w-4" /> Issue gift card
        </button>
      </div>

      {(error || listError) && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ?? adminErrorMessage(listError)}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Status</span>
          <select
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as "" | GiftCardStatus)
            }
            className="h-8 rounded-md border bg-transparent px-2"
          >
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Customer ID</span>
          <input
            value={customerFilter}
            onChange={(event) => setCustomerFilter(event.target.value)}
            placeholder="cus_..."
            className="h-8 w-52 rounded-md border bg-transparent px-2"
          />
        </label>
      </div>

      <section className="overflow-hidden rounded-lg border bg-card">
        <div className="flex items-center gap-2 border-b px-5 py-4">
          <Gift className="h-4 w-4" />
          <h2 className="text-base font-semibold">Issued cards</h2>
          <span className="ml-auto text-sm text-muted-foreground">
            {data ? `${data.count} total` : ""}
          </span>
        </div>

        {!data ? (
          <div className="h-40 animate-pulse bg-muted" />
        ) : data.giftCards.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">
            No gift cards match this filter.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Code</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Balance</th>
                <th className="px-3 py-2">Initial</th>
                <th className="px-3 py-2">Customer</th>
                <th className="px-3 py-2">Expires</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.giftCards.map((card) => (
                <tr key={card.id}>
                  <td className="px-3 py-2 font-mono">
                    •••• {card.codeLast4}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={
                        card.status === "active"
                          ? "rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900"
                          : "rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                      }
                    >
                      {card.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {formatMoney(card.balance, card.currencyCode)}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {formatMoney(card.initialAmount, card.currencyCode)}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-muted-foreground">
                    {card.customerId ?? "—"}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {formatDate(card.expiresAt)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => setDetailId(card.id)}
                      className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                    >
                      Open
                    </button>
                    {card.status === "active" ? (
                      <button
                        type="button"
                        onClick={() => void disable(card)}
                        disabled={disablingId === card.id}
                        className="ml-3 text-muted-foreground hover:text-destructive disabled:opacity-50"
                        aria-label={`Disable card ending ${card.codeLast4}`}
                      >
                        <Slash className="h-4 w-4" />
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {issuing ? (
        <IssueGiftCardDialog
          api={api!}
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

function CodeOnce({
  code,
  label,
}: {
  code: string;
  label: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-md border-2 border-foreground/20 bg-muted/40 p-4">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded bg-background px-3 py-2 font-mono text-base tracking-wider">
          {code}
        </code>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(code).then(() => setCopied(true));
          }}
          className="inline-flex h-8 items-center gap-1 rounded-md border px-2 text-sm"
        >
          <Copy className="h-3.5 w-3.5" /> {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        This is the only time the full code is shown. Store it somewhere safe
        before closing this dialog.
      </p>
    </div>
  );
}

function IssueGiftCardDialog({
  api,
  onClose,
  onIssued,
}: {
  api: AdminApi;
  onClose: () => void;
  onIssued: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [form, setForm] = useState({
    amount: "",
    currencyCode: "usd",
    customerId: "",
    expiresAt: "",
  });
  const [issued, setIssued] = useState<GiftCardIssuedDTO | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  function updateField(key: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!saving) {
      onClose();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) {
      return;
    }
    const currencyCode = form.currencyCode.trim().toLowerCase();
    const amount = majorToMinor(form.amount, currencyCode);
    if (!Number.isInteger(amount) || amount <= 0) {
      setError("Amount must be a positive number.");
      return;
    }
    if (!/^[a-z]{3}$/.test(currencyCode)) {
      setError("Currency must be a three-letter code such as usd.");
      return;
    }

    setError(null);
    setSaving(true);
    try {
      const result = await api.giftCards.issue({
        amount,
        currencyCode,
        customerId: form.customerId.trim() || undefined,
        expiresAt: form.expiresAt
          ? new Date(form.expiresAt).toISOString()
          : undefined,
      });
      setIssued(result);
      await onIssued();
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
      onClick={(event) => {
        if (event.target === dialogRef.current && !saving) {
          onClose();
        }
      }}
      className="m-auto w-[min(30rem,100vw)] rounded-lg border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="space-y-4 p-5">
        <div className="space-y-1">
          <h2 id={titleId} className="text-lg font-semibold">
            Issue gift card
          </h2>
          <p className="text-sm text-muted-foreground">
            The amount is charged to the store&#39;s gift card liability, not to
            a customer.
          </p>
        </div>

        {error && (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        {issued ? (
          <div className="space-y-4">
            {issued.code ? (
              <CodeOnce code={issued.code} label="Gift card code" />
            ) : (
              <p className="text-sm text-muted-foreground">
                This card was already issued. Reveal the code from the card
                detail page if encryption is configured.
              </p>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-9 w-full rounded-md border bg-foreground text-sm text-background"
            >
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Amount</span>
                <input
                  value={form.amount}
                  onChange={(event) =>
                    updateField("amount", event.target.value)
                  }
                  inputMode="decimal"
                  placeholder="50.00"
                  required
                  className="h-8 rounded-md border bg-transparent px-2"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Currency</span>
                <input
                  value={form.currencyCode}
                  onChange={(event) =>
                    updateField("currencyCode", event.target.value)
                  }
                  maxLength={3}
                  required
                  className="h-8 rounded-md border bg-transparent px-2 uppercase"
                />
              </label>
            </div>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">
                Customer ID (optional)
              </span>
              <input
                value={form.customerId}
                onChange={(event) =>
                  updateField("customerId", event.target.value)
                }
                placeholder="cus_..."
                className="h-8 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Expires (optional)</span>
              <input
                type="datetime-local"
                value={form.expiresAt}
                onChange={(event) =>
                  updateField("expiresAt", event.target.value)
                }
                className="h-8 rounded-md border bg-transparent px-2"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="h-9 rounded-md border px-3 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-9 rounded-md border bg-foreground px-3 text-sm text-background disabled:opacity-50"
              >
                {saving ? "Issuing…" : "Issue card"}
              </button>
            </div>
          </>
        )}
      </form>
    </dialog>
  );
}

function GiftCardDetailDialog({
  api,
  giftCardId,
  onClose,
  onChanged,
}: {
  api: AdminApi;
  giftCardId: string;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [actionCode, setActionCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, mutate } = useSWR<GiftCardDetailDTO>(
    ["admin-gift-card", giftCardId],
    () => api.giftCards.get(giftCardId),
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

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!busy) {
      onClose();
    }
  }

  async function run(action: "disable" | "regenerate" | "reveal") {
    if (
      action !== "reveal" &&
      !window.confirm(
        action === "disable"
          ? "Disable this card? Its balance is kept but it cannot be spent."
          : "Regenerate the code? The old code stops working immediately."
      )
    ) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (action === "disable") {
        await api.giftCards.disable(giftCardId);
      } else if (action === "regenerate") {
        const result = await api.giftCards.regenerateCode(giftCardId);
        setActionCode(result.code);
      } else {
        const result = await api.giftCards.revealCode(giftCardId);
        setActionCode(result.code);
      }
      await Promise.all([mutate(), onChanged()]);
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const card = data;
  const currencyCode = card?.currencyCode ?? "usd";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) {
          onClose();
        }
      }}
      className="m-auto w-[min(44rem,100vw)] rounded-lg border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 id={titleId} className="text-lg font-semibold">
              {card ? `Card •••• ${card.codeLast4}` : "Gift card"}
            </h2>
            {card ? (
              <p className="text-sm text-muted-foreground">
                {card.status} · {formatMoney(card.balance, card.currencyCode)} of{" "}
                {formatMoney(card.initialAmount, card.currencyCode)} remaining
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border px-3 py-1.5 text-sm"
          >
            Close
          </button>
        </div>

        {(error || loadError) && (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error ?? adminErrorMessage(loadError)}
          </div>
        )}

        {actionCode ? (
          <CodeOnce code={actionCode} label="New code" />
        ) : null}

        {!card ? (
          <div className="h-40 animate-pulse rounded-md bg-muted" />
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">Customer</dt>
                <dd className="font-mono text-xs">{card.customerId ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Order</dt>
                <dd className="font-mono text-xs">{card.orderId ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Expires</dt>
                <dd>{formatDate(card.expiresAt)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Created</dt>
                <dd>{formatDate(card.createdAt)}</dd>
              </div>
            </dl>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void run("reveal")}
                disabled={busy}
                className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm disabled:opacity-50"
              >
                <Eye className="h-3.5 w-3.5" /> Reveal code
              </button>
              <button
                type="button"
                onClick={() => void run("regenerate")}
                disabled={busy}
                className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Regenerate code
              </button>
              {card.status === "active" ? (
                <button
                  type="button"
                  onClick={() => void run("disable")}
                  disabled={busy}
                  className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm text-destructive disabled:opacity-50"
                >
                  <Slash className="h-3.5 w-3.5" /> Disable card
                </button>
              ) : null}
            </div>

            <div className="overflow-hidden rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Balance after</th>
                    <th className="px-3 py-2">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {card.transactions.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-3 py-4 text-muted-foreground"
                      >
                        No ledger entries.
                      </td>
                    </tr>
                  ) : (
                    card.transactions.map((transaction) => (
                      <tr key={transaction.id}>
                        <td className="px-3 py-2">{transaction.type}</td>
                        <td className="px-3 py-2">
                          {transaction.amount > 0 ? "+" : ""}
                          {formatMoney(transaction.amount, currencyCode)}
                        </td>
                        <td className="px-3 py-2">
                          {formatMoney(transaction.balanceAfter, currencyCode)}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {new Date(transaction.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
