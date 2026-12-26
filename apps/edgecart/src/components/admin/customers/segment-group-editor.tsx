import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/common/select-field";
import {
  MAX_DEPTH,
  newCondition,
  newGroup,
  type EditorGroup,
  type EditorNode,
} from "@/lib/admin/customer-segment-editor";
import { ConditionEditor } from "@/components/admin/customers/segment-condition-editor";
import type { CustomerSegmentRuleMatch } from "@edgecart/contract";

export function GroupEditor({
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
        <SelectField
          value={group.match}
          onValueChange={(next) =>
            onChange({
              ...group,
              match: next as CustomerSegmentRuleMatch,
            })
          }
          aria-label="Group match"
          className="w-auto"
          options={[
            { value: "all", label: "Match ALL (AND)" },
            { value: "any", label: "Match ANY (OR)" },
          ]}
        />
        <Button
          type="button"
          variant="outline"
          className="text-xs"
          onClick={() =>
            onChange({
              ...group,
              children: [...group.children, newCondition()],
            })
          }
        >
          + Condition
        </Button>
        {depth < MAX_DEPTH ? (
          <Button
            type="button"
            variant="outline"
            className="text-xs"
            onClick={() =>
              onChange({
                ...group,
                children: [...group.children, newGroup()],
              })
            }
          >
            + Nested group
          </Button>
        ) : null}
        {onRemove ? (
          <Button
            type="button"
            variant="outline"
            onClick={onRemove}
            className="ml-auto text-xs text-muted-foreground hover:text-destructive"
            aria-label="Remove group"
          >
            Remove group
          </Button>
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
