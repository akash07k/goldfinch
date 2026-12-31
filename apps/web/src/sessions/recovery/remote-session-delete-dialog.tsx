import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DeletionTarget } from "./session-delete";

export function RemoteSessionDeleteDialog({
  target,
  onClose,
  finalFocus,
}: {
  target: DeletionTarget | null;
  onClose: () => void;
  finalFocus?: () => HTMLElement | null;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent initialFocus={cancel} finalFocus={finalFocus} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Remote session deletion unavailable</DialogTitle>
          <DialogDescription>
            This client does not offer deletion on a remote backend. No file was deleted. Stop the
            backend before managing its session files manually.
          </DialogDescription>
        </DialogHeader>
        <p>Backend session file: {target?.sessionFile}</p>
        <DialogFooter>
          <Button ref={cancel} type="button" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
