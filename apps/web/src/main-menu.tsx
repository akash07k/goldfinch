import { useRef } from "react";
import { Menubar } from "@base-ui/react/menubar";
import { Menu } from "@base-ui/react/menu";
import { Button } from "@/components/ui/button";
import { activateMenuAccelerator } from "./sessions/navigation/tree/session-menu";

type UpdateActions = {
  desktopAvailable: boolean;
  backendAvailable: boolean;
  disabled: boolean;
  updateAvailable: boolean;
  openDesktop: () => void;
  openBackend: () => void;
};

const itemClass =
  "cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground";
const popupClass = "rounded-md border bg-popover p-1 text-popover-foreground shadow-md";

export function MainMenu({
  canNavigate,
  canSearch,
  showPaths,
  setShowPaths,
  desktop,
  updates,
  onNewSession,
  onNewChat,
  onSearch,
  onQuit,
  onProviders,
  onSettings,
  onConnections,
  onShortcuts,
}: {
  canNavigate: boolean;
  canSearch: boolean;
  showPaths: boolean;
  setShowPaths: (show: boolean) => void;
  desktop: boolean;
  updates: UpdateActions;
  onNewSession: () => void;
  onNewChat: () => void;
  onSearch: () => void;
  onQuit: () => void;
  onProviders: () => void;
  onSettings: () => void;
  onConnections: () => void;
  onShortcuts: () => void;
}) {
  const pending = useRef<(() => void) | null>(null);
  const sessionTrigger = useRef<HTMLButtonElement>(null);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const helpTrigger = useRef<HTMLButtonElement>(null);
  const dispatch = (open: boolean, trigger: HTMLButtonElement | null) => {
    if (open || !pending.current) return;
    const action = pending.current;
    pending.current = null;
    trigger?.focus();
    action();
  };
  const defer = (action: () => void) => {
    pending.current = action;
  };
  return (
    <Menubar aria-label="Main actions">
      <Menu.Root onOpenChangeComplete={(open) => dispatch(open, sessionTrigger.current)}>
        <Menu.Trigger ref={sessionTrigger} aria-keyshortcuts="Alt+F9 Alt+;" render={<Button />}>
          Session
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup className={popupClass} onKeyDownCapture={activateMenuAccelerator}>
              <Menu.Group>
                <Menu.Item
                  className={itemClass}
                  disabled={!canNavigate}
                  data-accelerator="n"
                  onClick={() => defer(onNewSession)}
                >
                  New workspace session (N)
                </Menu.Item>
                <Menu.Item
                  className={itemClass}
                  disabled={!canNavigate}
                  data-accelerator="c"
                  onClick={() => defer(onNewChat)}
                >
                  New chat (C)
                </Menu.Item>
                <Menu.Item
                  className={itemClass}
                  disabled={!canSearch}
                  data-accelerator="s"
                  onClick={() => defer(onSearch)}
                >
                  Search sessions (S)
                </Menu.Item>
                <Menu.CheckboxItem
                  className={itemClass}
                  checked={showPaths}
                  disabled={!canSearch}
                  data-accelerator="p"
                  onCheckedChange={(checked) => setShowPaths(checked)}
                >
                  <Menu.CheckboxItemIndicator aria-hidden="true">✓ </Menu.CheckboxItemIndicator>
                  Show session paths (P)
                </Menu.CheckboxItem>
                {desktop && (
                  <Menu.Item
                    className={itemClass}
                    data-accelerator="x"
                    onClick={() => defer(onQuit)}
                  >
                    Exit Goldfinch (X)
                  </Menu.Item>
                )}
              </Menu.Group>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <Menu.Root onOpenChangeComplete={(open) => dispatch(open, toolsTrigger.current)}>
        <Menu.Trigger ref={toolsTrigger} render={<Button />}>
          Tools
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup className={popupClass} onKeyDownCapture={activateMenuAccelerator}>
              <Menu.Group>
                <Menu.Item
                  className={itemClass}
                  data-accelerator="p"
                  onClick={() => defer(onProviders)}
                >
                  Provider management (P)
                </Menu.Item>
                <Menu.Item
                  className={itemClass}
                  data-accelerator="s"
                  onClick={() => defer(onSettings)}
                >
                  Settings (S)
                </Menu.Item>
                <Menu.Item
                  className={itemClass}
                  data-accelerator="c"
                  onClick={() => defer(onConnections)}
                >
                  Connections (C)
                </Menu.Item>
                <Menu.SubmenuRoot>
                  <Menu.SubmenuTrigger
                    className={itemClass}
                    disabled={updates.disabled}
                    data-accelerator="u"
                  >
                    Updates{updates.updateAvailable ? " (update available)" : ""} (U)
                  </Menu.SubmenuTrigger>
                  <Menu.Portal>
                    <Menu.Positioner>
                      <Menu.Popup className={popupClass} onKeyDownCapture={activateMenuAccelerator}>
                        <Menu.Group>
                          {updates.desktopAvailable && (
                            <Menu.Item
                              className={itemClass}
                              data-accelerator="d"
                              onClick={() => defer(updates.openDesktop)}
                            >
                              Desktop updates (D)
                            </Menu.Item>
                          )}
                          {updates.backendAvailable && (
                            <Menu.Item
                              className={itemClass}
                              data-accelerator="c"
                              onClick={() => defer(updates.openBackend)}
                            >
                              Connected backend updates (C)
                            </Menu.Item>
                          )}
                        </Menu.Group>
                      </Menu.Popup>
                    </Menu.Positioner>
                  </Menu.Portal>
                </Menu.SubmenuRoot>
              </Menu.Group>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <Menu.Root onOpenChangeComplete={(open) => dispatch(open, helpTrigger.current)}>
        <Menu.Trigger ref={helpTrigger} render={<Button />}>
          Help
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup className={popupClass} onKeyDownCapture={activateMenuAccelerator}>
              <Menu.Group>
                <Menu.Item
                  className={itemClass}
                  data-accelerator="k"
                  onClick={() => defer(onShortcuts)}
                >
                  Keyboard shortcuts (K)
                </Menu.Item>
              </Menu.Group>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </Menubar>
  );
}
