import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { pressOnEnter } from "../action-shortcuts";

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
  const choose = useRef<HTMLButtonElement>(null);
  return (
    <Field>
      <FieldLabel htmlFor={id}>Backend project folder</FieldLabel>
      <Input
        id={id}
        value={path}
        disabled={disabled}
        aria-describedby={`${id}-description`}
        onChange={(event) => setPath(event.currentTarget.value)}
        onKeyDown={(event) => pressOnEnter(event, choose.current)}
      />
      <FieldDescription id={`${id}-description`}>
        Enter an absolute folder path on the selected backend machine.
      </FieldDescription>
      <Button
        ref={choose}
        type="button"
        variant="outline"
        disabled={disabled || !path}
        onClick={() => onSelect(path)}
      >
        Use backend project folder
      </Button>
      {selected && <FieldDescription>Chosen folder: {selected}</FieldDescription>}
    </Field>
  );
}
