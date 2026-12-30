import type { ReactNode } from "react";
import type { ConversationSelection, SessionDiscovery } from "contracts";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { sessionPathKey } from "../sessions/session-path";
import type { ConversationTab } from "./use-conversation-tabs";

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
  const active = selection
    ? tabs.find((tab) => sessionPathKey(tab.sessionFile) === sessionPathKey(selection.sessionFile))
    : undefined;
  const value = active?.sessionFile ?? "__empty_conversation__";
  const label = (tab: ConversationTab) => {
    const key = sessionPathKey(tab.sessionFile);
    const match =
      discovery?.type === "session-discovery"
        ? discovery.directories
            .flatMap((directory) => directory.sessions)
            .find((entry) => sessionPathKey(entry.path) === key)
        : undefined;
    return match?.name || match?.firstMessage || tab.sessionFile.split(/[\\/]/).pop() || "Session";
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
        <>
          <TabsList aria-label="Conversations" activateOnFocus={false}>
            {tabs.map((tab) => (
              <TabsTrigger
                key={sessionPathKey(tab.sessionFile)}
                value={tab.sessionFile}
                data-session-tab={tab.sessionFile}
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
          {active && (
            <Button
              type="button"
              disabled={!canSwitch}
              aria-label={`Close ${label(active)} tab`}
              onClick={() => onClose(active)}
            >
              Close tab
            </Button>
          )}
        </>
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
