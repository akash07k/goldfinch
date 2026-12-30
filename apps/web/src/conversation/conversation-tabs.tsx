import { useRef, useState, type ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import type { ConversationSelection, SessionDiscovery } from "contracts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cancelIgnoredEscape } from "../escape-key";
import { activateMenuAccelerator } from "../sessions/navigation/tree/session-menu";
import { sessionPathKey } from "../sessions/session-path";
import type { ConversationTab } from "./use-conversation-tabs";

export function conversationTabLabel(tab: ConversationTab, discovery?: SessionDiscovery) {
  const key = sessionPathKey(tab.sessionFile);
  const match =
    discovery?.type === "session-discovery"
      ? discovery.directories
          .flatMap((directory) => directory.sessions)
          .find((entry) => sessionPathKey(entry.path) === key)
      : undefined;
  return match?.name || match?.firstMessage || tab.sessionFile.split(/[\\/]/).pop() || "Session";
}

export function ConversationTabs({
  tabs,
  selection,
  discovery,
  canSwitch,
  onActivate,
  onClose,
  children,
}: {
  tabs: ConversationTab[];
  selection: ConversationSelection | null | undefined;
  discovery?: SessionDiscovery;
  canSwitch: boolean;
  onActivate: (tab: ConversationTab) => void;
  onClose: (tab: ConversationTab) => void;
  children: ReactNode;
}) {
  const [menuTarget, setMenuTarget] = useState<{
    tab: ConversationTab;
    item: HTMLElement;
    atItem: boolean;
  }>();
  const [menuOpen, setMenuOpen] = useState(false);
  const pointed = useRef<HTMLElement>(null);
  const pendingClose = useRef<ConversationTab>(undefined);
  const active = selection
    ? tabs.find((tab) => sessionPathKey(tab.sessionFile) === sessionPathKey(selection.sessionFile))
    : undefined;
  const value = active?.sessionFile ?? "__empty_conversation__";
  const label = (tab: ConversationTab) => conversationTabLabel(tab, discovery);
  const openMenu = (item: HTMLElement | null, atItem: boolean) => {
    const tab = tabs.find((entry) => entry.sessionFile === item?.dataset.sessionTab);
    if (!tab || !item) return;
    item.focus();
    setMenuTarget({ tab, item, atItem });
    setMenuOpen(true);
  };
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const tab = tabs.find((entry) => entry.sessionFile === next);
        if (tab && tab !== active) onActivate(tab);
      }}
    >
      {tabs.length > 0 && (
        <ContextMenu.Root
          open={menuOpen}
          onOpenChange={(open, details) => {
            if (open) openMenu(pointed.current, false);
            else if (!(details.reason === "escape-key" && cancelIgnoredEscape(details)))
              setMenuOpen(false);
          }}
          onOpenChangeComplete={(open) => {
            if (open || !pendingClose.current) return;
            const tab = pendingClose.current;
            pendingClose.current = undefined;
            onClose(tab);
          }}
        >
          <ContextMenu.Trigger
            onPointerDownCapture={(event) => {
              pointed.current =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>('[role="tab"][data-session-tab]')
                  : null;
            }}
            onContextMenuCapture={(event) => {
              pointed.current =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>('[role="tab"][data-session-tab]')
                  : null;
              if (!pointed.current) event.stopPropagation();
              else pointed.current.focus();
            }}
            onKeyDownCapture={(event) => {
              const item = event.target instanceof HTMLElement ? event.target : null;
              if (!item?.matches('[role="tab"][data-session-tab]')) return;
              if (
                (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) &&
                !event.repeat &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229 &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.metaKey
              ) {
                event.preventDefault();
                event.stopPropagation();
                openMenu(item, true);
              }
            }}
          >
            <TabsList aria-label="Conversations" activateOnFocus={false}>
              {tabs.map((tab) => (
                <TabsTrigger
                  key={sessionPathKey(tab.sessionFile)}
                  value={tab.sessionFile}
                  data-session-tab={tab.sessionFile}
                  aria-haspopup="menu"
                  aria-keyshortcuts={tab === active ? "Alt+;" : undefined}
                  onKeyDown={(event) => {
                    if (
                      event.key !== "Delete" ||
                      event.nativeEvent.isComposing ||
                      event.altKey ||
                      event.ctrlKey ||
                      event.metaKey ||
                      event.shiftKey
                    )
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    onClose(tab);
                  }}
                >
                  {label(tab)}
                </TabsTrigger>
              ))}
            </TabsList>
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Positioner anchor={menuTarget?.atItem ? menuTarget.item : undefined}>
              <ContextMenu.Popup
                aria-label={menuTarget ? `Actions for ${label(menuTarget.tab)}` : "Tab actions"}
                className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
                finalFocus={() => (menuTarget?.item.isConnected ? menuTarget.item : false)}
                onKeyDownCapture={activateMenuAccelerator}
                onContextMenu={(event) => event.preventDefault()}
              >
                <ContextMenu.Item
                  className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                  data-accelerator="c"
                  disabled={Boolean(menuTarget && menuTarget.tab === active && !canSwitch)}
                  onClick={() => {
                    pendingClose.current = menuTarget?.tab;
                  }}
                >
                  Close tab (C)
                </ContextMenu.Item>
              </ContextMenu.Popup>
            </ContextMenu.Positioner>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      )}
      <TabsContent
        value={value}
        role={active ? "tabpanel" : "region"}
        aria-label={active ? undefined : "Conversation"}
      >
        {children}
      </TabsContent>
      {tabs
        .filter((tab) => tab !== active)
        .map((tab) => (
          <TabsContent key={sessionPathKey(tab.sessionFile)} value={tab.sessionFile} keepMounted />
        ))}
    </Tabs>
  );
}
