import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useId } from "react";

export function MetadataField({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const helpId = `${id}-help`;

  return (
    <Field>
      <FieldLabel
        htmlFor={id}
        className="font-normal leading-normal text-muted-foreground"
      >
        Metadata (JSON)
      </FieldLabel>
      <Textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={6}
        spellCheck={false}
        disabled={disabled}
        aria-describedby={helpId}
        className="field-sizing-fixed min-h-0 resize-y font-mono text-xs"
      />
      <FieldDescription id={helpId} className="text-xs">
        JSON object. Only changed keys are sent; removing a key clears it.
      </FieldDescription>
    </Field>
  );
}
