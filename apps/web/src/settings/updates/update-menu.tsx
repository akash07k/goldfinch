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
import { BackendUpdateControls } from "./backend-update-controls";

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
          ) : backendOpen ? (
            <BackendUpdateControls />
          ) : null}
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>
    </>
  );
}
