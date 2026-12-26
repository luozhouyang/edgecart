import { ListPagination } from "@/components/admin/list-pagination";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { isFormDirty } from "@/lib/admin/form-dirty";
import type { AdminRequest } from "@edgecart/admin-api";
import {
  CUSTOMER_SEGMENT_RULE_FIELDS,
  CUSTOMER_SEGMENT_RULE_OPERATORS,
  parseCustomerSegmentMetafieldField,
} from "@edgecart/contract";
import type {
  CustomerDTO,
  CustomerSegmentDTO,
  CustomerSegmentPreviewCustomerDTO,
  CustomerSegmentRuleCondition,
  CustomerSegmentRuleField,
  CustomerSegmentRuleGroup,
  CustomerSegmentRuleMatch,
  CustomerSegmentRuleOperator,
  CustomerSegmentRules,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Filter, Pencil, Plus, Trash2, Users } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/customers/segments")({
  head: () => ({ meta: [{ title: "Customer segments — EdgeCart" }] }),
  component: CustomerSegmentsPage,
});

interface SegmentListResponse {
  customerSegments: CustomerSegmentDTO[];
  count: number;
  limit: number;
  offset: number;
}

interface SegmentMembersResponse {
  customers: CustomerDTO[];
  count: number;
  limit: number;
  offset: number;
}

interface PreviewResponse {
  count: number;
  sample: CustomerSegmentPreviewCustomerDTO[];
}

const FIELD_LABELS: Record<string, string> = {
  "customer.email": "Email",
  "customer.email_domain": "Email domain",
  "customer.first_name": "First name",
  "customer.last_name": "Last name",
  "customer.country": "Country (default address)",
  "customer.created_at": "Created at",
  "customer.orders_count": "Orders count",
  "customer.total_spent": "Total spent (minor units)",
  "customer.first_order_at": "First order at",
  "customer.last_order_at": "Last order at",
  "customer.group_ids": "Customer group id",
};

const METAFIELD_FIELD_OPTION = "customer.metafield";

const OPERATOR_LABELS: Record<CustomerSegmentRuleOperator, string> = {
  eq: "equals",
  ne: "not equals",
  gt: "greater than",
  gte: "greater or equal",
  lt: "less than",
  lte: "less or equal",
  in: "in list",
  nin: "not in list",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  before: "before",
  after: "after",
  within_last_days: "within last days",
  exists: "exists",
};

const TEXT_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "in",
  "nin",
  "contains",
  "starts_with",
  "ends_with",
  "exists",
];
const COUNTRY_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "in",
  "nin",
];
const NUMBER_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "nin",
];
const TIMESTAMP_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "nin",
  "before",
  "after",
  "within_last_days",
  "exists",
];
const GROUP_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "in",
  "nin",
];

const METAFIELD_OPERATORS: CustomerSegmentRuleOperator[] = [
  ...CUSTOMER_SEGMENT_RULE_OPERATORS,
];

const OPERATORS_BY_FIELD: Record<string, CustomerSegmentRuleOperator[]> = {
  "customer.email": TEXT_OPERATORS,
  "customer.email_domain": TEXT_OPERATORS,
  "customer.first_name": TEXT_OPERATORS,
  "customer.last_name": TEXT_OPERATORS,
  "customer.country": COUNTRY_OPERATORS,
  "customer.created_at": TIMESTAMP_OPERATORS,
  "customer.orders_count": NUMBER_OPERATORS,
  "customer.total_spent": NUMBER_OPERATORS,
  "customer.first_order_at": TIMESTAMP_OPERATORS,
  "customer.last_order_at": TIMESTAMP_OPERATORS,
  "customer.group_ids": GROUP_OPERATORS,
};

type FieldKind =
  | "text"
  | "country"
  | "number"
  | "timestamp"
  | "groups"
  | "metafield";

function fieldKind(field: string): FieldKind {
  if (field === METAFIELD_FIELD_OPTION || field.startsWith("customer.metafield.")) {
    return "metafield";
  }
  if (field === "customer.country") return "country";
  if (field === "customer.orders_count" || field === "customer.total_spent") {
    return "number";
  }
  if (
    field === "customer.created_at" ||
    field === "customer.first_order_at" ||
    field === "customer.last_order_at"
  ) {
    return "timestamp";
  }
  if (field === "customer.group_ids") return "groups";
  return "text";
}

function fieldLabel(field: string): string {
  if (FIELD_LABELS[field]) {
    return FIELD_LABELS[field]!;
  }
  if (field === METAFIELD_FIELD_OPTION) {
    return "Metafield";
  }
  const metafield = parseCustomerSegmentMetafieldField(field);
  if (metafield) {
    return `Metafield ${metafield.namespace}.${metafield.key}`;
  }
  return field;
}

function operatorsForField(field: string): CustomerSegmentRuleOperator[] {
  if (field === METAFIELD_FIELD_OPTION || fieldKind(field) === "metafield") {
    return METAFIELD_OPERATORS;
  }
  return OPERATORS_BY_FIELD[field] ?? TEXT_OPERATORS;
}

const MAX_DEPTH = 5;
const MAX_IN_VALUES = 100;
const MAX_CONDITIONS = 90;
const MAX_TEXT_VALUE_LENGTH = 320;
const SEGMENT_PAGE_SIZE = 100;
const MEMBER_PAGE_SIZE = 10;

let editorIdSequence = 0;
function nextEditorId(prefix: string): string {
  editorIdSequence += 1;
  return `${prefix}_${editorIdSequence}`;
}

interface EditorCondition {
  kind: "condition";
  id: string;
  field: string;
  metafieldNamespace: string;
  metafieldKey: string;
  operator: CustomerSegmentRuleOperator;
  value: string;
}

interface EditorGroup {
  kind: "group";
  id: string;
  match: CustomerSegmentRuleMatch;
  children: EditorNode[];
}

type EditorNode = EditorCondition | EditorGroup;

function newCondition(): EditorCondition {
  return {
    kind: "condition",
    id: nextEditorId("cond"),
    field: "customer.email",
    metafieldNamespace: "",
    metafieldKey: "",
    operator: "eq",
    value: "",
  };
}

function newGroup(): EditorGroup {
  return {
    kind: "group",
    id: nextEditorId("group"),
    match: "all",
    children: [newCondition()],
  };
}

function isRuleGroup(
  entry: CustomerSegmentRuleCondition | CustomerSegmentRuleGroup
): entry is CustomerSegmentRuleGroup {
  return "conditions" in entry;
}

function formatEditorValue(
  field: string,
  operator: CustomerSegmentRuleOperator,
  value: unknown
): string {
  if (operator === "exists") {
    return "";
  }
  if (operator === "in" || operator === "nin") {
    return Array.isArray(value) ? value.map(String).join(", ") : "";
  }
  if (fieldKind(field) === "number" && operator === "within_last_days") {
    return value === undefined || value === null ? "" : String(value);
  }
  return value === undefined || value === null ? "" : String(value);
}

function rulesToEditor(rules: CustomerSegmentRules): EditorGroup {
  return {
    kind: "group",
    id: nextEditorId("group"),
    match: rules.match,
    children: rules.conditions.map((entry): EditorNode => {
      if (isRuleGroup(entry)) {
        return rulesToEditor(entry);
      }
      const metafield = parseCustomerSegmentMetafieldField(entry.field);
      return {
        kind: "condition",
        id: nextEditorId("cond"),
        field: metafield ? METAFIELD_FIELD_OPTION : entry.field,
        metafieldNamespace: metafield?.namespace ?? "",
        metafieldKey: metafield?.key ?? "",
        operator: entry.operator,
        value: formatEditorValue(entry.field, entry.operator, entry.value),
      };
    }),
  };
}

function conditionField(condition: EditorCondition): CustomerSegmentRuleField {
  if (condition.field !== METAFIELD_FIELD_OPTION) {
    return condition.field as CustomerSegmentRuleField;
  }
  const candidate = `customer.metafield.${condition.metafieldNamespace.trim()}.${condition.metafieldKey.trim()}`;
  if (!parseCustomerSegmentMetafieldField(candidate)) {
    throw new Error(
      "Metafield namespace and key must use letters, digits, underscores or hyphens (1-100 characters)."
    );
  }
  return candidate as CustomerSegmentRuleField;
}

function parseScalarValue(
  field: string,
  operator: CustomerSegmentRuleOperator,
  raw: string
): string | number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${fieldLabel(field)} needs a value.`);
  }
  if (operator === "within_last_days") {
    const days = Number(trimmed);
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      throw new Error("within_last_days must be an integer from 0 to 3650.");
    }
    return days;
  }
  const kind = fieldKind(field);
  if (kind === "number") {
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
      throw new Error(`${fieldLabel(field)} must be an integer.`);
    }
    if (parsed < 0) {
      throw new Error(`${fieldLabel(field)} cannot be negative.`);
    }
    return parsed;
  }
  if (kind === "country" && !/^[a-z]{2}$/i.test(trimmed)) {
    throw new Error("Country values must be two-letter country codes.");
  }
  if (kind === "country" || kind === "groups") {
    if (kind === "groups" && trimmed.length > 128) {
      throw new Error("Customer group ids must be at most 128 characters.");
    }
    return trimmed;
  }
  if (kind === "timestamp" || operator === "before" || operator === "after") {
    const parsed = /^\d+$/.test(trimmed)
      ? new Date(Number(trimmed))
      : new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error("Timestamp values must be valid ISO dates.");
    }
    return trimmed;
  }
  if (trimmed.length > MAX_TEXT_VALUE_LENGTH) {
    throw new Error(
      `Text values must be at most ${MAX_TEXT_VALUE_LENGTH} characters.`
    );
  }
  return trimmed;
}

function editorConditionToRule(
  condition: EditorCondition
): CustomerSegmentRuleCondition {
  const field = conditionField(condition);
  const operators = operatorsForField(condition.field);
  if (!operators.includes(condition.operator)) {
    throw new Error(
      `Operator ${condition.operator} is not valid for ${fieldLabel(condition.field)}.`
    );
  }
  if (condition.operator === "exists") {
    return { field, operator: condition.operator };
  }
  if (condition.operator === "in" || condition.operator === "nin") {
    const parts = condition.value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 0) {
      throw new Error(
        `${fieldLabel(condition.field)} needs at least one list value.`
      );
    }
    if (parts.length > MAX_IN_VALUES) {
      throw new Error(
        `${fieldLabel(condition.field)} accepts at most ${MAX_IN_VALUES} values.`
      );
    }
    return {
      field,
      operator: condition.operator,
      value: parts.map((part) =>
        parseScalarValue(field, "eq", part)
      ),
    };
  }
  return {
    field,
    operator: condition.operator,
    value: parseScalarValue(field, condition.operator, condition.value),
  };
}

function editorGroupToRules(
  group: EditorGroup,
  depth: number,
  state: { conditions: number } = { conditions: 0 }
): CustomerSegmentRuleGroup {
  if (depth > MAX_DEPTH) {
    throw new Error(`Rules cannot nest deeper than ${MAX_DEPTH} groups.`);
  }
  if (group.children.length === 0) {
    throw new Error("Each rule group needs at least one condition.");
  }
  return {
    match: group.match,
    conditions: group.children.map((child) => {
      if (child.kind === "group") {
        return editorGroupToRules(child, depth + 1, state);
      }
      state.conditions += 1;
      if (state.conditions > MAX_CONDITIONS) {
        throw new Error(
          `Rules can contain at most ${MAX_CONDITIONS} conditions.`
        );
      }
      return editorConditionToRule(child);
    }),
  };
}

function buildRules(root: EditorGroup): CustomerSegmentRules {
  return editorGroupToRules(root, 0);
}

function summarizeRules(rules: CustomerSegmentRules): string {
  let conditions = 0;
  const visit = (group: CustomerSegmentRuleGroup) => {
    for (const entry of group.conditions) {
      if (isRuleGroup(entry)) {
        visit(entry);
      } else {
        conditions += 1;
      }
    }
  };
  visit(rules);
  return `${rules.match === "all" ? "ALL" : "ANY"} · ${conditions} condition${
    conditions === 1 ? "" : "s"
  }`;
}

function CustomerSegmentsPage() {
  const { currentStoreId } = useCurrentStore();
  const { request } = useAdminRequest();
  const [segmentOffset, setSegmentOffset] = useState(0);
  const {
    data: segmentData,
    error: segmentError,
    mutate: mutateSegments,
  } = useSWR<SegmentListResponse>(
    currentStoreId
      ? ["admin-customer-segments", currentStoreId, segmentOffset]
      : null,
    () =>
      request!<SegmentListResponse>(
        `/customer-segments?limit=${SEGMENT_PAGE_SIZE}&offset=${segmentOffset}`
      ),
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
  } = useSWR<SegmentMembersResponse>(
    currentStoreId && selectedSegment
      ? [
          "admin-customer-segment-members",
          currentStoreId,
          selectedSegment.id,
          memberOffset,
        ]
      : null,
    () =>
      request!<SegmentMembersResponse>(
        `/customer-segments/${selectedSegmentId!}/customers?limit=${MEMBER_PAGE_SIZE}&offset=${memberOffset}`
      ),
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
    if (!window.confirm("Delete this customer segment?")) return;
    setError(null);
    try {
      await request!(`/customer-segments/${id}`, { method: "DELETE" });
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
        <button
          type="button"
          onClick={() => setDialogState({ segment: null })}
          className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
        >
          <Plus className="h-4 w-4" /> New segment
        </button>
      </div>

      {(error || segmentError || memberError) && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ??
            adminErrorMessage(segmentError ?? memberError)}
        </div>
      )}

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4" />
          <h2 className="text-base font-semibold">Segments</h2>
        </div>

        {!segmentData ? (
          <div className="h-32 animate-pulse rounded-md bg-muted" />
        ) : segmentData.customerSegments.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No customer segments yet.
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Rules</th>
                  <th className="px-3 py-2">Description</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {segmentData.customerSegments.map((segment) => (
                  <tr key={segment.id}>
                    <td className="px-3 py-2 font-medium">{segment.name}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {summarizeRules(segment.rules)}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {segment.description ?? "—"}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => selectMembers(segment)}
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`View members of ${segment.name}`}
                          title="Members"
                        >
                          <Users className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDialogState({ segment })}
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`Edit ${segment.name}`}
                          title="Edit"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeSegment(segment.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${segment.name}`}
                          title="Delete"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
      </section>

      {selectedSegment ? (
        <section className="space-y-4 rounded-lg border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4" />
              <h2 className="text-base font-semibold">
                Members of {selectedSegment.name}
              </h2>
            </div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span>
                {memberCount === 0
                  ? "0 members"
                  : `${memberCurrentOffset + 1}–${Math.min(
                      memberCurrentOffset + memberLimit,
                      memberCount
                    )} of ${memberCount}`}
              </span>
              <button
                type="button"
                disabled={memberOffset <= 0}
                onClick={() =>
                  setMemberOffset(Math.max(0, memberOffset - MEMBER_PAGE_SIZE))
                }
                className="h-7 rounded-md border px-2 text-xs disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={memberCurrentOffset + memberLimit >= memberCount}
                onClick={() =>
                  setMemberOffset(memberOffset + MEMBER_PAGE_SIZE)
                }
                className="h-7 rounded-md border px-2 text-xs disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>

          {!memberData ? (
            <div className="h-24 animate-pulse rounded-md bg-muted" />
          ) : memberData.customers.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No customers match this segment.
            </p>
          ) : (
            <div className="overflow-hidden rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {memberData.customers.map((customer) => (
                    <tr key={customer.id}>
                      <td className="px-3 py-2 font-medium">
                        {[customer.firstName, customer.lastName]
                          .filter(Boolean)
                          .join(" ") || "—"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {customer.email ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {new Date(customer.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {dialogState && request ? (
        <SegmentDialog
          key={dialogState.segment?.id ?? "new"}
          segment={dialogState.segment}
          request={request}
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

function SegmentDialog({
  segment,
  request,
  onClose,
  onSaved,
}: {
  segment: CustomerSegmentDTO | null;
  request: AdminRequest;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewRequestId = useRef(0);
  const titleId = useId();
  const [initialValues] = useState(() => ({
    name: segment?.name ?? "",
    description: segment?.description ?? "",
    root: segment ? rulesToEditor(segment.rules) : newGroup(),
  }));
  const [name, setName] = useState(initialValues.name);
  const [description, setDescription] = useState(initialValues.description);
  const [root, setRoot] = useState<EditorGroup>(initialValues.root);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [previewSample, setPreviewSample] = useState<
    CustomerSegmentPreviewCustomerDTO[]
  >([]);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = isFormDirty(initialValues, { name, description, root });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      previewRequestId.current += 1;
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  const preview = useMemo(() => {
    try {
      return {
        json: JSON.stringify(buildRules(root), null, 2),
        error: null as string | null,
      };
    } catch (cause) {
      return {
        json: "",
        error:
          cause instanceof Error ? cause.message : "Invalid segment rules.",
      };
    }
  }, [root]);

  function updateRoot(next: EditorGroup) {
    previewRequestId.current += 1;
    setRoot(next);
    setPreviewCount(null);
    setPreviewSample([]);
    setPreviewError(null);
    setPreviewing(false);
  }

  function requestClose() {
    if (saving) {
      return;
    }
    if (
      dirty &&
      !window.confirm("Discard unsaved changes and close the segment editor?")
    ) {
      return;
    }
    onClose();
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    requestClose();
  }

  async function handlePreview() {
    const requestId = previewRequestId.current + 1;
    previewRequestId.current = requestId;
    let rules: CustomerSegmentRules;
    try {
      rules = buildRules(root);
    } catch (cause) {
      setPreviewing(false);
      setPreviewError(
        cause instanceof Error ? cause.message : "Invalid segment rules."
      );
      setPreviewCount(null);
      setPreviewSample([]);
      return;
    }
    setPreviewError(null);
    setPreviewing(true);
    try {
      const result = await request<PreviewResponse>(
        "/customer-segments/preview",
        { method: "POST", body: { rules } }
      );
      if (requestId !== previewRequestId.current) return;
      setPreviewCount(result.count);
      setPreviewSample(result.sample ?? []);
    } catch (cause) {
      if (requestId !== previewRequestId.current) return;
      setPreviewCount(null);
      setPreviewSample([]);
      setPreviewError(adminErrorMessage(cause));
    } finally {
      if (requestId === previewRequestId.current) {
        setPreviewing(false);
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Segment name is required.");
      return;
    }
    let rules: CustomerSegmentRules;
    try {
      rules = buildRules(root);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Invalid segment rules."
      );
      return;
    }

    setError(null);
    setSaving(true);
    try {
      const body = {
        name: trimmedName,
        description:
          description.trim().length > 0 ? description.trim() : null,
        rules,
      };
      if (segment) {
        await request(`/customer-segments/${segment.id}`, {
          method: "POST",
          body,
        });
      } else {
        await request("/customer-segments", { method: "POST", body });
      }
      await onSaved();
      onClose();
    } catch (cause) {
      try {
        await onSaved();
      } catch {
        // Keep the original save error when revalidation also fails.
      }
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
        if (event.target === dialogRef.current) {
          requestClose();
        }
      }}
      className="m-0 ml-auto h-dvh w-[min(56rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            {segment ? "Edit customer segment" : "New customer segment"}
          </h2>
          <p className="text-sm text-muted-foreground">
            Compose nested AND/OR rule groups. Rules are validated locally and
            again on the server.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="space-y-4">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Name</span>
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                  maxLength={120}
                  className="h-8 rounded-md border bg-transparent px-2"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Description</span>
                <textarea
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  maxLength={2000}
                  rows={2}
                  className="rounded-md border bg-transparent px-2 py-1"
                />
              </label>

              <div className="space-y-2">
                <div className="text-sm font-medium">Rules</div>
                <GroupEditor
                  group={root}
                  depth={0}
                  onChange={updateRoot}
                />
              </div>
            </div>

            <aside className="space-y-4">
              <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">JSON preview</span>
                </div>
                {preview.error ? (
                  <p className="text-xs text-destructive">{preview.error}</p>
                ) : (
                  <pre className="max-h-64 overflow-auto rounded bg-muted/50 p-2 text-xs">
                    {preview.json}
                  </pre>
                )}
              </div>

              <div className="space-y-2 rounded-md border p-3">
                <button
                  type="button"
                  onClick={() => void handlePreview()}
                  disabled={previewing || preview.error !== null}
                  className="h-8 w-full rounded-md border px-3 text-sm disabled:opacity-50"
                >
                  {previewing ? "Previewing…" : "Preview matching count"}
                </button>
                {previewError ? (
                  <p className="text-xs text-destructive">{previewError}</p>
                ) : previewCount !== null ? (
                  <div className="space-y-2">
                    <p className="text-sm">
                      <span className="font-semibold">{previewCount}</span>{" "}
                      matching customer{previewCount === 1 ? "" : "s"}
                    </p>
                    {previewSample.length > 0 ? (
                      <ul className="space-y-1 text-xs text-muted-foreground">
                        {previewSample.map((customer) => {
                          const name = [customer.firstName, customer.lastName]
                            .filter(Boolean)
                            .join(" ");
                          return (
                            <li key={customer.id} className="truncate">
                              <span className="text-foreground">
                                {name || customer.email || customer.id}
                              </span>
                              {name && customer.email
                                ? ` · ${customer.email}`
                                : ""}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {previewCount > previewSample.length ? (
                      <p className="text-xs text-muted-foreground">
                        Showing first {previewSample.length} of {previewCount}.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Count customers and show a sample of the first 10 matches.
                  </p>
                )}
              </div>
            </aside>
          </div>
        </div>

        {error ? (
          <div className="mx-5 mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 border-t p-4">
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
            disabled={saving || preview.error !== null}
            className="h-8 rounded-md border bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50"
          >
            {saving ? "Saving…" : segment ? "Save changes" : "Create segment"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function GroupEditor({
  group,
  depth,
  onChange,
  onRemove,
}: {
  group: EditorGroup;
  depth: number;
  onChange: (next: EditorGroup) => void;
  onRemove?: () => void;
}) {
  function updateChild(index: number, next: EditorNode) {
    onChange({
      ...group,
      children: group.children.map((child, childIndex) =>
        childIndex === index ? next : child
      ),
    });
  }

  function removeChild(index: number) {
    onChange({
      ...group,
      children: group.children.filter((_, childIndex) => childIndex !== index),
    });
  }

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={group.match}
          onChange={(event) =>
            onChange({
              ...group,
              match: event.target.value as CustomerSegmentRuleMatch,
            })
          }
          aria-label="Group match"
          className="h-8 rounded-md border bg-transparent px-2 text-sm"
        >
          <option value="all">Match ALL (AND)</option>
          <option value="any">Match ANY (OR)</option>
        </select>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...group,
              children: [...group.children, newCondition()],
            })
          }
          className="h-8 rounded-md border px-2 text-xs"
        >
          + Condition
        </button>
        {depth < MAX_DEPTH ? (
          <button
            type="button"
            onClick={() =>
              onChange({
                ...group,
                children: [...group.children, newGroup()],
              })
            }
            className="h-8 rounded-md border px-2 text-xs"
          >
            + Nested group
          </button>
        ) : null}
        {onRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="ml-auto h-8 rounded-md border px-2 text-xs text-muted-foreground hover:text-destructive"
            aria-label="Remove group"
          >
            Remove group
          </button>
        ) : null}
      </div>

      <div className="space-y-2">
        {group.children.map((child, index) =>
          child.kind === "group" ? (
            <GroupEditor
              key={child.id}
              group={child}
              depth={depth + 1}
              onChange={(next) => updateChild(index, next)}
              onRemove={() => removeChild(index)}
            />
          ) : (
            <ConditionEditor
              key={child.id}
              condition={child}
              onChange={(next) => updateChild(index, next)}
              onRemove={
                group.children.length > 1
                  ? () => removeChild(index)
                  : undefined
              }
            />
          )
        )}
      </div>
    </div>
  );
}

function ConditionEditor({
  condition,
  onChange,
  onRemove,
}: {
  condition: EditorCondition;
  onChange: (next: EditorCondition) => void;
  onRemove?: () => void;
}) {
  const operators = operatorsForField(condition.field);
  const isList =
    condition.operator === "in" || condition.operator === "nin";
  const kind = fieldKind(condition.field);
  const isMetafield = kind === "metafield";
  const needsValue = condition.operator !== "exists";
  const placeholder = isList
    ? kind === "number"
      ? "1, 2, 3"
      : "value1, value2"
    : condition.operator === "within_last_days"
      ? "30"
      : kind === "number"
        ? "2"
        : kind === "country"
          ? "US"
          : kind === "timestamp" ||
              condition.operator === "before" ||
              condition.operator === "after"
            ? "2026-01-01T00:00:00.000Z"
            : kind === "groups"
              ? "cusgrp_..."
              : isMetafield
                ? "value (definition type decides comparison)"
                : "value";

  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-2">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto]">
        <select
          value={condition.field}
          onChange={(event) => {
            const field = event.target.value;
            const nextOperators = operatorsForField(field);
            onChange({
              ...condition,
              field,
              metafieldNamespace:
                field === METAFIELD_FIELD_OPTION
                  ? condition.metafieldNamespace
                  : "",
              metafieldKey:
                field === METAFIELD_FIELD_OPTION ? condition.metafieldKey : "",
              operator: nextOperators.includes(condition.operator)
                ? condition.operator
                : nextOperators[0]!,
              value: "",
            });
          }}
          aria-label="Rule field"
          className="h-8 rounded-md border bg-background px-2 text-sm"
        >
          {CUSTOMER_SEGMENT_RULE_FIELDS.map((field) => (
            <option key={field} value={field}>
              {fieldLabel(field)} ({field})
            </option>
          ))}
          <option value={METAFIELD_FIELD_OPTION}>
            Metafield (customer.metafield.namespace.key)
          </option>
        </select>

        <select
          value={condition.operator}
          onChange={(event) =>
            onChange({
              ...condition,
              operator: event.target.value as CustomerSegmentRuleOperator,
              value: "",
            })
          }
          aria-label="Rule operator"
          className="h-8 rounded-md border bg-background px-2 text-sm"
        >
          {CUSTOMER_SEGMENT_RULE_OPERATORS.filter((operator) =>
            operators.includes(operator)
          ).map((operator) => (
            <option key={operator} value={operator}>
              {OPERATOR_LABELS[operator]} ({operator})
            </option>
          ))}
        </select>

        <input
          value={needsValue ? condition.value : ""}
          onChange={(event) =>
            onChange({ ...condition, value: event.target.value })
          }
          disabled={!needsValue}
          placeholder={needsValue ? placeholder : "no value needed"}
          aria-label="Rule value"
          className="h-8 rounded-md border bg-background px-2 text-sm disabled:opacity-50"
        />

        <button
          type="button"
          onClick={onRemove}
          disabled={!onRemove}
          className="h-8 rounded-md border px-2 text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
          aria-label="Remove condition"
        >
          Remove
        </button>
      </div>
      {condition.field === METAFIELD_FIELD_OPTION ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            value={condition.metafieldNamespace}
            onChange={(event) =>
              onChange({
                ...condition,
                metafieldNamespace: event.target.value,
              })
            }
            placeholder="namespace"
            aria-label="Metafield namespace"
            maxLength={100}
            className="h-8 rounded-md border bg-background px-2 text-sm"
          />
          <input
            value={condition.metafieldKey}
            onChange={(event) =>
              onChange({ ...condition, metafieldKey: event.target.value })
            }
            placeholder="key"
            aria-label="Metafield key"
            maxLength={100}
            className="h-8 rounded-md border bg-background px-2 text-sm"
          />
        </div>
      ) : null}
    </div>
  );
}