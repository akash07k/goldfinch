import { useRef, useState, type RefObject } from "react";
import type { ConversationState, FoundationStateEvent, SessionDiscovery } from "contracts";
import { Button } from "@/components/ui/button";
import type { ConversationNavigationControl } from "./conversation/conversation-view";
import { announceForeground } from "./feedback/foreground-announcement";
import type { FeedbackMuteState } from "./feedback/use-feedback-mute";
import { MainMenu } from "./main-menu";
import type { Connection } from "./platform/foundation";
import { isRemoteMode } from "./platform/http";
import { desktopAction, hasDesktop } from "./platform/platform";
import type { useDesktopAvailability } from "./platform/use-desktop-availability";
import { UpdateMenu } from "./settings/updates/update-menu";
import { AppInfo } from "./settings/updates/app-info";
import type { useUpdateVersions } from "./settings/updates/use-update-versions";

export function ApplicationMenu({
  state,
  conversation,
  sessionList,
  connection,
  desktop,
  updates,
  showPaths,
  setShowPaths,
  navigation,
  providers,
  settings,
  connections,
  shortcuts,
  setDesktopError,
  conversationEmpty,
  mute,
}: {
  state?: FoundationStateEvent;
  conversation?: ConversationState;
  sessionList?: SessionDiscovery;
  connection: Connection;
  desktop: ReturnType<typeof useDesktopAvailability>["desktop"];
  updates: ReturnType<typeof useUpdateVersions>;
  showPaths: boolean;
  setShowPaths: (show: boolean) => void;
  navigation: RefObject<ConversationNavigationControl | null>;
  providers: RefObject<{ open: (provider?: string) => boolean } | null>;
  settings: RefObject<{ open: (section?: "logging") => boolean } | null>;
  connections: RefObject<{ open: () => boolean } | null>;
  shortcuts: RefObject<{ open: () => boolean } | null>;
  setDesktopError: (message: string) => void;
  conversationEmpty: boolean;
  mute: FeedbackMuteState;
}) {
  const appInfo = useRef<{ open: () => boolean }>(null);
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <Button
        id="main-menu-disclosure"
        type="button"
        aria-expanded={expanded}
        aria-controls="main-menu-content"
        aria-keyshortcuts="Alt+F9"
        onClick={(event) => {
          if (expanded) event.currentTarget.focus();
          setExpanded((current) => !current);
        }}
      >
        <span aria-hidden="true">{expanded ? "▾ " : "▸ "}</span>Menu
      </Button>
      <AppInfo
        state={state}
        connection={connection}
        desktopAvailable={desktop === "available"}
        mute={mute}
        controlRef={appInfo}
      />
      <UpdateMenu
        desktopAvailable={desktop === "available"}
        localBackend={hasDesktop() && !isRemoteMode()}
        available={Boolean(state) && connection === "connected"}
        backendVersion={state?.appVersion}
        desktopVersion={updates.version}
        desktopVersionError={updates.error}
        installUnavailableReason={
          isRemoteMode() ? "Select Local before installing a desktop update." : undefined
        }
      >
        {(updateActions) => (
          <div id="main-menu-content" hidden={!expanded}>
            <MainMenu
              canNavigate={Boolean(conversation) && connection === "connected"}
              canCloseTab={
                Boolean(conversation?.session) && !conversationEmpty && connection === "connected"
              }
              canSearch={
                Boolean(conversation) &&
                Boolean(
                  sessionList?.type === "session-discovery" || conversation?.background?.length,
                )
              }
              showPaths={showPaths}
              setShowPaths={setShowPaths}
              desktop={hasDesktop()}
              updates={updateActions}
              mute={mute}
              onNewSession={() => {
                if (!navigation.current?.newSession())
                  announceForeground("Session switching is unavailable.");
              }}
              onNewChat={() => {
                if (!navigation.current?.newChat())
                  announceForeground("Session switching is unavailable.");
              }}
              onSearch={() => {
                if (!navigation.current?.search())
                  announceForeground("Session search is unavailable.");
              }}
              onCloseTab={() => {
                if (!navigation.current?.closeCurrentTab())
                  announceForeground("There is no current tab to close.");
              }}
              onQuit={() =>
                void desktopAction("quit").catch((error: unknown) =>
                  setDesktopError(error instanceof Error ? error.message : String(error)),
                )
              }
              onProviders={() => {
                providers.current?.open();
              }}
              onSettings={() => {
                settings.current?.open();
              }}
              onConnections={() => {
                connections.current?.open();
              }}
              onShortcuts={() => {
                shortcuts.current?.open();
              }}
              onAppInfo={() => {
                appInfo.current?.open();
              }}
            />
          </div>
        )}
      </UpdateMenu>
    </>
  );
}
