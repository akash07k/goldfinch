import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { announceForeground } from "../../feedback/foreground-announcement";

const message =
  "The connected backend version changed. This browser may still be using an older frontend. Save or copy unsent work before reloading.";

export function BrowserReloadNotice() {
  const [open, setOpen] = useState(false);
  const keepWorking = useRef<HTMLButtonElement>(null);

  // A status region inserted with its text is often not read.
  useEffect(() => announceForeground(message), []);

  return (
    <>
      <div>
        <p>{message}</p>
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
              aria-keyshortcuts="Alt+C"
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
