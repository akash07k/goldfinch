import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { registerCopyRecovery } from "./clipboard";

export function CopyRecovery() {
  const [text, setText] = useState<string>();
  const pending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  useEffect(
    () =>
      registerCopyRecovery((value) => {
        if (pending.current) return false;
        pending.current = true;
        const active = document.activeElement;
        returnFocus.current = active instanceof HTMLElement ? active : null;
        setText(value);
        return true;
      }),
    [],
  );
  return (
    <Dialog
      open={text !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          pending.current = false;
          setText(undefined);
        }
      }}
    >
      <DialogContent
        initialFocus={input}
        finalFocus={() =>
          returnFocus.current?.isConnected && !returnFocus.current.closest("[hidden]")
            ? returnFocus.current
            : document.getElementById("conversation-draft")
        }
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>Copy text manually</DialogTitle>
          <DialogDescription>
            This browser could not copy automatically. The text is selected; press Ctrl+C (Command+C
            on macOS) to copy it.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="copy-recovery-text">Text to copy</FieldLabel>
          <Textarea
            ref={input}
            id="copy-recovery-text"
            value={text ?? ""}
            readOnly
            rows={8}
            onFocus={(event) => event.currentTarget.select()}
          />
        </Field>
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Close</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
