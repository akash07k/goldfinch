import { useRef, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import { Toolbar } from "@base-ui/react/toolbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function UpdateMenu({
  desktopAvailable,
  localBackend,
  backendVersion,
  openDesktopUpdates,
}: {
  desktopAvailable: boolean;
  localBackend: boolean;
  backendVersion?: string;
  openDesktopUpdates: () => void;
}) {
  const pending = useRef<"desktop" | "backend">(undefined);
  const [backendOpen, setBackendOpen] = useState(false);

  return (
    <>
      <Menu.Root
        onOpenChangeComplete={(open) => {
          if (open || !pending.current) return;
          const target = pending.current;
          pending.current = undefined;
          if (target === "desktop") openDesktopUpdates();
          else setBackendOpen(true);
        }}
      >
        <Menu.Trigger render={<Toolbar.Button render={<Button />} />}>Updates</Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup
              aria-label="Updates"
              className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
            >
              {desktopAvailable && (
                <Menu.Item
                  className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                  onClick={() => (pending.current = "desktop")}
                >
                  Desktop updates
                </Menu.Item>
              )}
              <Menu.Item
                className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                onClick={() => (pending.current = "backend")}
              >
                Connected backend updates
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <Dialog open={backendOpen} onOpenChange={setBackendOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Connected backend updates</DialogTitle>
            <DialogDescription>
              {backendVersion
                ? `Connected backend version ${backendVersion}.`
                : "The connected backend version is unavailable."}
            </DialogDescription>
          </DialogHeader>
          {localBackend ? (
            <p>This backend is part of the desktop application and updates with it.</p>
          ) : (
            <>
              <p>
                If this backend belongs to a desktop application, update it on that desktop. A
                standalone backend must be updated manually on its host.
              </p>
              <p>
                Before stopping it, warn all connected users and ask them to save or copy unsent
                work. The backend cannot count or save work held by other clients.
              </p>
              <p>
                Back up the package and user data, stop the backend, and replace its generated files
                together with the matching release package. Preserve configuration and user data,
                then restart it. If replacement or restart fails, restore the generated files from
                the same backup. See “Updating a standalone backend” in the user guide.
              </p>
            </>
          )}
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>
    </>
  );
}
