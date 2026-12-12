import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function BrowserReloadNotice() {
  const [open, setOpen] = useState(false);
  const keepWorking = useRef<HTMLButtonElement>(null);

  return (
    <>
      <div role="status">
        <p>
          The connected backend version changed. This browser may still be using an older frontend.
          Save or copy unsent work before reloading.
        </p>
        <Button type="button" onClick={() => setOpen(true)}>
          Review reload
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent initialFocus={keepWorking} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Reload this browser?</DialogTitle>
            <DialogDescription>
              Save or copy unsent work, including settings and attachments, before reloading. If
              this page is served separately from the backend, open its updated frontend instead.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              ref={keepWorking}
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Keep working
            </Button>
            <Button type="button" onClick={() => window.location.reload()}>
              Reload browser
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
