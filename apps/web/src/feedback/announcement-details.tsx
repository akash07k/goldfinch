import { useRef, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ForegroundDetails } from "./foreground-history";

export function AnnouncementDetails({
  details,
  onClose,
  returnFocus,
}: {
  details: ForegroundDetails | null;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  return (
    <Dialog open={details !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        initialFocus={title}
        finalFocus={returnFocus}
        showCloseButton={false}
        className="max-h-[calc(100vh-2rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            {details?.title}
          </DialogTitle>
        </DialogHeader>
        {details && "fields" in details && (
          <dl>
            {details.fields.map(({ label, value }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {details && "text" in details && <p>{details.text}</p>}
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
