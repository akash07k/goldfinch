import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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
import { UpdateSettings } from "./update-settings";
import { isQuitDraftPaused, subscribeQuitDraft } from "../../platform/quit-draft";
import { activateMenuAccelerator } from "../../sessions/navigation/tree/session-menu";

export function UpdateMenu({
  desktopAvailable,
  localBackend,
  available,
  backendVersion,
  desktopVersion,
  desktopVersionError,
  installUnavailableReason,
  children,
}: {
  desktopAvailable: boolean;
  localBackend: boolean;
  available: boolean;
  backendVersion?: string;
  desktopVersion?: string;
  desktopVersionError?: string;
  installUnavailableReason?: string;
  children?: (actions: {
    desktopAvailable: boolean;
    backendAvailable: boolean;
    disabled: boolean;
    updateAvailable: boolean;
    openDesktop: () => void;
    openBackend: () => void;
  }) => ReactNode;
}) {
  const pending = useRef<"desktop" | "backend">(undefined);
  const desktopTitle = useRef<HTMLHeadingElement>(null);
  const backendTitle = useRef<HTMLHeadingElement>(null);
  const [backendOpen, setBackendOpen] = useState(false);
  const [desktopOpen, setDesktopOpen] = useState(false);
  const [backendAvailable, setBackendAvailable] = useState(false);
  const [desktopUpdateAvailable, setDesktopUpdateAvailable] = useState(false);
  const quitPaused = useSyncExternalStore(subscribeQuitDraft, isQuitDraftPaused, isQuitDraftPaused);
  const updateAvailable =
    (desktopAvailable && desktopUpdateAvailable) ||
    (!localBackend && available && backendAvailable);

  return (
    <>
      {children ? (
        children({
          desktopAvailable,
          backendAvailable: !localBackend,
          disabled: quitPaused || (!desktopAvailable && localBackend),
          updateAvailable,
          openDesktop: () => setDesktopOpen(true),
          openBackend: () => setBackendOpen(true),
        })
      ) : (
        <Menu.Root
          onOpenChangeComplete={(open) => {
            if (open || !pending.current) return;
            const target = pending.current;
            pending.current = undefined;
            if (target === "desktop") setDesktopOpen(true);
            else setBackendOpen(true);
          }}
        >
          <Menu.Trigger
            disabled={quitPaused || (!desktopAvailable && localBackend)}
            render={<Toolbar.Button render={<Button />} />}
          >
            Updates{updateAvailable ? " (update available)" : ""}
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner>
              <Menu.Popup
                aria-label="Updates"
                className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
                onKeyDownCapture={activateMenuAccelerator}
              >
                {desktopAvailable && (
                  <Menu.Item
                    className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                    data-accelerator="d"
                    onClick={() => (pending.current = "desktop")}
                  >
                    Desktop updates{desktopUpdateAvailable ? " (update available)" : ""} (D)
                  </Menu.Item>
                )}
                {!localBackend && (
                  <Menu.Item
                    className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                    data-accelerator="c"
                    onClick={() => (pending.current = "backend")}
                  >
                    Connected backend updates
                    {available && backendAvailable ? " (update available)" : ""} (C)
                  </Menu.Item>
                )}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
      {desktopAvailable && (
        <UpdateSettings
          desktopVersion={desktopVersion}
          desktopVersionError={desktopVersionError}
          available={available && !quitPaused}
          installUnavailableReason={installUnavailableReason}
          autoCheck
          onAvailable={setDesktopUpdateAvailable}
        >
          {(content) => desktopDialog(content)}
        </UpdateSettings>
      )}
      {!localBackend && (
        <BackendUpdateControls available={available} autoCheck onAvailable={setBackendAvailable}>
          {(content) => backendDialog(content)}
        </BackendUpdateControls>
      )}
    </>
  );

  function desktopDialog(content: ReactNode) {
    return (
      <Dialog open={desktopOpen} onOpenChange={setDesktopOpen}>
        <DialogContent initialFocus={desktopTitle} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle ref={desktopTitle} tabIndex={-1}>
              Desktop updates
            </DialogTitle>
            <DialogDescription>
              Check and install updates to the desktop application.
              {localBackend && " The Local backend updates with the desktop application."}
            </DialogDescription>
          </DialogHeader>
          {content}
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>
    );
  }

  function backendDialog(content: ReactNode) {
    return (
      <Dialog open={backendOpen} onOpenChange={setBackendOpen}>
        <DialogContent initialFocus={backendTitle} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle ref={backendTitle} tabIndex={-1}>
              Connected backend updates
            </DialogTitle>
            <DialogDescription>
              {backendVersion
                ? `Connected backend version ${backendVersion}.`
                : "The connected backend version is unavailable."}
            </DialogDescription>
          </DialogHeader>
          {content}
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>
    );
  }
}
