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
    <div className="flex flex-col gap-1 text-sm">
      <label htmlFor={id} className="text-muted-foreground">
        Metadata (JSON)
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={6}
        spellCheck={false}
        disabled={disabled}
        aria-describedby={helpId}
        className="w-full resize-y rounded-md border bg-transparent px-2 py-1.5 font-mono text-xs disabled:cursor-not-allowed disabled:opacity-50"
      />
      <p id={helpId} className="text-xs text-muted-foreground">
        JSON object. Only changed keys are sent; removing a key clears it.
      </p>
    </div>
  );
}
