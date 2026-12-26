import { useConfirm } from "@/components/common/confirm-dialog";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  useCommerceRules,
  type CommerceRuleDocumentRequest,
} from "@/hooks/use-commerce-rules";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  CommerceRuleKind,
  CommerceRuleSetDTO,
  CommerceSimulationResponse,
  CommerceSimulationTotals,
} from "@edgecart/contract";
import { useEffect, useState } from "react";

function formatDocument(
  rules: CommerceRuleSetDTO["rules"]
): string {
  return JSON.stringify({ rules }, null, 2);
}

function parseEditor(text: string): CommerceRuleDocumentRequest {
  try {
    return JSON.parse(text) as CommerceRuleDocumentRequest;
  } catch (error) {
    throw new Error(
      `Invalid JSON: ${error instanceof Error ? error.message : "parse failed"}`
    );
  }
}

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(amount / 100);
  } catch {
    return `${amount} ${currency.toUpperCase()}`;
  }
}

function statusTone(status: string): string {
  switch (status) {
    case "active":
      return "bg-emerald-500/10 text-emerald-700";
    case "draft":
      return "bg-amber-500/10 text-amber-700";
    default:
      return "bg-muted text-muted-foreground";
  }
}

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge
      variant="secondary"
      className={`capitalize ${statusTone(status)}`}
    >
      {status}
    </Badge>
  );
}

function Totals({
  totals,
  currency,
  label,
}: {
  totals: CommerceSimulationTotals;
  currency: string;
  label: string;
}) {
  const rows: { label: string; value: number }[] = [
    { label: "Subtotal", value: totals.subtotal },
    { label: "Discounts", value: totals.discountTotal },
    { label: "Tax", value: totals.taxTotal },
    { label: "Total", value: totals.total },
  ];
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="font-mono">{money(row.value, currency)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function SimulationResult({
  simulation,
  kind,
}: {
  simulation: CommerceSimulationResponse;
  kind: CommerceRuleKind;
}) {
  return (
    <div className="space-y-4" aria-live="polite">
      {simulation.block ? (
        <Alert
          variant="destructive"
          className="border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <p className="font-medium">Checkout blocked</p>
          <p>
            Rule <code>{simulation.block.ruleId}</code>:{" "}
            {simulation.block.reason}
          </p>
        </Alert>
      ) : kind === "checkout" ? (
        <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-700">
          Checkout is allowed by this rule set.
        </p>
      ) : null}

      {kind === "discount" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Totals
            totals={simulation.originalTotals}
            currency={simulation.currencyCode}
            label="Before rules"
          />
          <Totals
            totals={simulation.totals}
            currency={simulation.currencyCode}
            label="After rules"
          />
        </div>
      )}

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Matched rules
        </p>
        {simulation.matched.length === 0 ? (
          <p className="text-sm text-muted-foreground">None</p>
        ) : (
          <ul className="mt-1 flex flex-wrap gap-1">
            {simulation.matched.map((id) => (
              <li
                key={id}
                className="rounded-full bg-muted px-2 py-0.5 font-mono text-xs"
              >
                {id}
              </li>
            ))}
          </ul>
        )}
      </div>

      {kind === "discount" && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Adjustments
          </p>
          {simulation.adjustments.length === 0 ? (
            <p className="text-sm text-muted-foreground">None</p>
          ) : (
            <ul className="mt-1 space-y-1 text-sm">
              {simulation.adjustments.map((adjustment, index) => (
                <li
                  key={`${adjustment.kind}-${index}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border p-2"
                >
                  <span>
                    <span className="font-medium">{adjustment.kind}</span>
                    {adjustment.code ? (
                      <span className="ml-2 font-mono text-xs text-muted-foreground">
                        {adjustment.code}
                      </span>
                    ) : null}
                    {adjustment.targetId ? (
                      <span className="ml-2 font-mono text-xs text-muted-foreground">
                        {adjustment.targetId}
                      </span>
                    ) : null}
                  </span>
                  <span className="font-mono">
                    -
                    {money(
                      adjustment.amount.minorUnits,
                      adjustment.amount.currency
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Dropped rules
        </p>
        {simulation.dropped.length === 0 ? (
          <p className="text-sm text-muted-foreground">None</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {simulation.dropped.map((entry) => (
              <li key={entry.ruleId} className="text-muted-foreground">
                <code>{entry.ruleId}</code>: {entry.reason.replaceAll("_", " ")}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function VersionRow({
  ruleSet,
  kind,
  busy,
  onActivate,
  onArchive,
}: {
  ruleSet: CommerceRuleSetDTO;
  kind: CommerceRuleKind;
  busy: boolean;
  onActivate: (ruleSet: CommerceRuleSetDTO) => void;
  onArchive: (ruleSet: CommerceRuleSetDTO) => void;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div>
        <p className="flex items-center gap-2 font-medium">
          Version {ruleSet.version}
          <StatusBadge status={ruleSet.status} />
        </p>
        <p className="text-xs text-muted-foreground">
          {ruleSet.rules.length} rule{ruleSet.rules.length === 1 ? "" : "s"}
          {" · "}
          <span className="font-mono">{ruleSet.id}</span>
          {" · "}
          {new Date(ruleSet.createdAt).toLocaleString()}
        </p>
      </div>
      <div className="flex gap-2">
        {ruleSet.status === "draft" ? (
          <Button
            size="sm"
            onClick={() => onActivate(ruleSet)}
            disabled={busy}
            aria-label={`Activate ${kind} rule version ${ruleSet.version}`}
          >
            Activate
          </Button>
        ) : null}
        {ruleSet.status !== "archived" ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onArchive(ruleSet)}
            disabled={busy}
            aria-label={`Archive ${kind} rule version ${ruleSet.version}`}
          >
            Archive
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function CommerceRuleSetPage({
  kind,
  showSettingsBackLink = false,
}: {
  kind: CommerceRuleKind;
  showSettingsBackLink?: boolean;
}) {
  const confirm = useConfirm();
  const {
    storeId,
    ruleSets,
    active,
    isLoading,
    error,
    pendingAction,
    saveDraft,
    activate,
    archive,
    simulate,
  } = useCommerceRules(kind);
  const label = kind === "discount" ? "Discount rules" : "Checkout rules";
  const [text, setText] = useState(() =>
    formatDocument([])
  );
  const [seededStore, setSeededStore] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cartId, setCartId] = useState("");
  const [simulationError, setSimulationError] = useState<string | null>(null);
  const [simulation, setSimulation] =
    useState<CommerceSimulationResponse | null>(null);

  useEffect(() => {
    if (!storeId || isLoading || seededStore === storeId) {
      return;
    }
    setText(formatDocument(active?.rules ?? []));
    setSeededStore(storeId);
    setSimulation(null);
    setNotice(null);
    setActionError(null);
    setParseError(null);
  }, [storeId, isLoading, active, seededStore]);

  if (!storeId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its {kind} rules.
      </div>
    );
  }

  const busy = pendingAction !== null;

  function readEditor(): CommerceRuleDocumentRequest | undefined {
    setParseError(null);
    try {
      return parseEditor(text);
    } catch (parseFailure) {
      setParseError(
        parseFailure instanceof Error
          ? parseFailure.message
          : "The rule editor does not contain valid JSON."
      );
      return undefined;
    }
  }

  async function onSave() {
    setActionError(null);
    setNotice(null);
    const document = readEditor();
    if (document === undefined) {
      return;
    }
    try {
      const saved = await saveDraft(document);
      setNotice(`Saved version ${saved.version} as a draft.`);
      setSeededStore(storeId);
    } catch (saveFailure) {
      setActionError(adminErrorMessage(saveFailure));
    }
  }

  async function onActivate(ruleSet: CommerceRuleSetDTO) {
    const confirmed = await confirm({
      title: `Activate version ${ruleSet.version}?`,
      description: `The currently active ${kind} rule set is archived and new carts use this version immediately.`,
      confirmLabel: "Activate",
    });
    if (!confirmed) {
      return;
    }
    setActionError(null);
    setNotice(null);
    try {
      const activated = await activate(ruleSet.id);
      setNotice(`Version ${activated.version} is now active.`);
    } catch (activateFailure) {
      setActionError(adminErrorMessage(activateFailure));
    }
  }

  async function onArchive(ruleSet: CommerceRuleSetDTO) {
    const confirmed = await confirm({
      title: `Archive version ${ruleSet.version}?`,
      description:
        ruleSet.status === "active"
          ? `The store will have no active ${kind} rules.`
          : "",
      confirmLabel: "Archive",
      destructive: ruleSet.status === "active",
    });
    if (!confirmed) {
      return;
    }
    setActionError(null);
    setNotice(null);
    try {
      const archived = await archive(ruleSet.id);
      setNotice(`Version ${archived.version} archived.`);
    } catch (archiveFailure) {
      setActionError(adminErrorMessage(archiveFailure));
    }
  }

  async function onSimulate() {
    setSimulationError(null);
    setSimulation(null);
    if (cartId.trim().length === 0) {
      setSimulationError("Enter a cart id to simulate against.");
      return;
    }
    const document = readEditor();
    if (document === undefined) {
      return;
    }
    try {
      const result = await simulate({
        rules: Array.isArray(document) ? document : (document.rules ?? []),
        cartId: cartId.trim(),
      });
      setSimulation(result);
    } catch (simulateFailure) {
      setSimulationError(adminErrorMessage(simulateFailure));
    }
  }

  const description =
    kind === "discount"
      ? "Versioned cart discounts. Active rules apply before plugin hooks and update cart and checkout totals; they never block checkout."
      : "Versioned checkout policies. A matching block rule stops checkout before any write; cart discounts remain visible. Discount rules are validated separately.";

  return (
    <div className="mx-auto max-w-6xl space-y-8 p-8">
      {showSettingsBackLink ? <SettingsBackLink /> : null}
      <div>
        <h1 className="text-2xl font-bold">{label}</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          {description} The active rule set is{" "}
          {active ? (
            <span className="font-medium text-foreground">
              version {active.version}
            </span>
          ) : (
            <span className="font-medium text-foreground">none</span>
          )}
          .
        </p>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading rule sets...</p>
      ) : null}
      {error ? (
        <Alert
          variant="destructive"
          className="border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          Failed to load {label.toLowerCase()}: {adminErrorMessage(error)}
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
        <Card>
          <CardHeader>
            <CardTitle>Rule editor</CardTitle>
            <CardDescription>
              Edit the <code>{`{ "rules": [...] }`}</code> document.{" "}
              {kind === "discount"
                ? "Allowed actions: order_discount_percent, order_discount_amount, line_discount_percent."
                : "Allowed action: block_checkout. Discount actions belong to Discount rules."}{" "}
              The server rejects unknown fields, duplicate ids, invalid values,
              and rule sets larger than 32KB.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="commerce-rules-json">Rules JSON</Label>
              <Textarea
                id="commerce-rules-json"
                value={text}
                onChange={(event) => setText(event.target.value)}
                spellCheck={false}
                aria-invalid={parseError !== null}
                aria-describedby={
                  parseError ? "commerce-rules-json-error" : undefined
                }
                className="field-sizing-fixed min-h-[420px] p-3 font-mono text-xs leading-5"
              />
              {parseError ? (
                <p
                  id="commerce-rules-json-error"
                  className="text-sm text-destructive"
                >
                  {parseError}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button onClick={onSave} disabled={busy}>
                {pendingAction === "save" ? "Saving..." : "Save draft"}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setText(formatDocument(active?.rules ?? []));
                  setParseError(null);
                  setNotice(
                    active
                      ? `Loaded active version ${active.version}.`
                      : "Loaded an empty document."
                  );
                }}
                disabled={busy}
              >
                Load active
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setText(formatDocument([]));
                  setParseError(null);
                }}
                disabled={busy}
              >
                Reset to empty
              </Button>
            </div>

            {notice ? (
              <p role="status" className="text-sm text-emerald-700">
                {notice}
              </p>
            ) : null}
            {actionError ? (
              <Alert variant="destructive" className="px-3 py-2 text-sm">
                {actionError}
              </Alert>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Simulator</CardTitle>
            <CardDescription>
              Evaluate the editor rules against an existing cart. Nothing is
              persisted, and discount totals use the same adjustment validator
              as live cart reads.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="commerce-rules-cart-id">Cart id</Label>
              <Input
                id="commerce-rules-cart-id"
                value={cartId}
                onChange={(event) => setCartId(event.target.value)}
                placeholder="cart_..."
                autoComplete="off"
              />
            </div>
            <Button
              onClick={onSimulate}
              disabled={busy}
              aria-busy={pendingAction === "simulate"}
            >
              {pendingAction === "simulate" ? "Simulating..." : "Simulate"}
            </Button>

            {simulationError ? (
              <Alert variant="destructive" className="px-3 py-2 text-sm">
                {simulationError}
              </Alert>
            ) : null}
            {simulation ? (
              <SimulationResult simulation={simulation} kind={kind} />
            ) : (
              <p className="text-sm text-muted-foreground">
                Enter a cart id to see matched rules, drops, blocks
                {kind === "discount"
                  ? ", adjustments and adjusted totals."
                  : " and the checkout decision."}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Version history</CardTitle>
          <CardDescription>
            Newest first. Only one version per rule kind can be active;
            activating another archives the previous active version.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {ruleSets.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No rule sets yet. Save a draft to create version 1.
            </p>
          ) : (
            <ul className="divide-y">
              {ruleSets.map((ruleSet) => (
                <VersionRow
                  key={ruleSet.id}
                  ruleSet={ruleSet}
                  kind={kind}
                  busy={busy}
                  onActivate={onActivate}
                  onArchive={onArchive}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
