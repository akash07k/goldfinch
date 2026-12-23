import type { RefObject } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { pressOnEnter } from "../../../action-shortcuts";

export function BackendFilePath({
  input,
  submit,
  path,
  onChange,
}: {
  input: RefObject<HTMLInputElement | null>;
  submit: RefObject<HTMLButtonElement | null>;
  path: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor="backend-session-file">Backend file path</FieldLabel>
      <Input
        ref={input}
        id="backend-session-file"
        value={path}
        aria-describedby="backend-session-file-description"
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => pressOnEnter(event, submit.current)}
      />
      <FieldDescription id="backend-session-file-description">
        Enter a path on the selected backend, absolute or relative to its working directory.
      </FieldDescription>
    </Field>
  );
}
