import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function BackendProjectFolder({
  id,
  disabled,
  onSelect,
  selected,
}: {
  id: string;
  disabled: boolean;
  onSelect: (path: string) => void;
  selected?: string;
}) {
  const [path, setPath] = useState("");
  return (
    <Field>
      <FieldLabel htmlFor={id}>Backend project folder</FieldLabel>
      <Input
        id={id}
        value={path}
        disabled={disabled}
        aria-describedby={`${id}-description`}
        onChange={(event) => setPath(event.currentTarget.value)}
      />
      <FieldDescription id={`${id}-description`}>
        Enter an absolute folder path on the selected backend machine.
      </FieldDescription>
      <Button
        type="button"
        variant="outline"
        disabled={disabled || !path}
        focusableWhenDisabled
        onClick={() => onSelect(path)}
      >
        Use backend project folder
      </Button>
      {selected && <FieldDescription>Chosen folder: {selected}</FieldDescription>}
    </Field>
  );
}
