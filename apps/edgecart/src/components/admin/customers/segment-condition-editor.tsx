import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/common/select-field";
import {
  METAFIELD_FIELD_OPTION,
  OPERATOR_LABELS,
  fieldKind,
  fieldLabel,
  operatorsForField,
  type EditorCondition,
} from "@/lib/admin/customer-segment-editor";
import {
  CUSTOMER_SEGMENT_RULE_FIELDS,
  CUSTOMER_SEGMENT_RULE_OPERATORS,
} from "@edgecart/contract";
import type { CustomerSegmentRuleOperator } from "@edgecart/contract";

export function ConditionEditor({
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
        <SelectField
          value={condition.field}
          onValueChange={(field) => {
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
          options={[
            ...CUSTOMER_SEGMENT_RULE_FIELDS.map((field) => ({
              value: field,
              label: `${fieldLabel(field)} (${field})`,
            })),
            {
              value: METAFIELD_FIELD_OPTION,
              label: "Metafield (customer.metafield.namespace.key)",
            },
          ]}
        />

        <SelectField
          value={condition.operator}
          onValueChange={(operator) =>
            onChange({
              ...condition,
              operator: operator as CustomerSegmentRuleOperator,
              value: "",
            })
          }
          aria-label="Rule operator"
          options={CUSTOMER_SEGMENT_RULE_OPERATORS.filter((operator) =>
            operators.includes(operator)
          ).map((operator) => ({
            value: operator,
            label: `${OPERATOR_LABELS[operator]} (${operator})`,
          }))}
        />

        <Input
          value={needsValue ? condition.value : ""}
          onChange={(event) =>
            onChange({ ...condition, value: event.target.value })
          }
          disabled={!needsValue}
          placeholder={needsValue ? placeholder : "no value needed"}
          aria-label="Rule value"
        />

        <Button
          type="button"
          variant="outline"
          onClick={onRemove}
          disabled={!onRemove}
          className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
          aria-label="Remove condition"
        >
          Remove
        </Button>
      </div>
      {condition.field === METAFIELD_FIELD_OPTION ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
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
          />
          <Input
            value={condition.metafieldKey}
            onChange={(event) =>
              onChange({ ...condition, metafieldKey: event.target.value })
            }
            placeholder="key"
            aria-label="Metafield key"
            maxLength={100}
          />
        </div>
      ) : null}
    </div>
  );
}