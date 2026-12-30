import type { RefObject } from "react";
import type { ConversationState, FoundationStateEvent, SessionDiscovery } from "contracts";
import type { ConversationNavigationControl } from "./conversation/conversation-view";
import { announceForeground } from "./feedback/foreground-announcement";
import { MainMenu } from "./main-menu";
import type { Connection } from "./platform/foundation";
import { isRemoteMode } from "./platform/http";
import { desktopAction, hasDesktop } from "./platform/platform";
import type { useDesktopAvailability } from "./platform/use-desktop-availability";
import { UpdateMenu } from "./settings/updates/update-menu";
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
}) {
  return (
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
        <MainMenu
          canNavigate={Boolean(conversation) && connection === "connected"}
          canSearch={
            Boolean(conversation) &&
            Boolean(sessionList?.type === "session-discovery" || conversation?.background?.length)
          }
          showPaths={showPaths}
          setShowPaths={setShowPaths}
          desktop={hasDesktop()}
          updates={updateActions}
          onNewSession={() => {
            if (!navigation.current?.newSession())
              announceForeground("Session switching is unavailable.");
          }}
          onNewChat={() => {
            if (!navigation.current?.newChat())
              announceForeground("Session switching is unavailable.");
          }}
          onSearch={() => {
            if (!navigation.current?.search()) announceForeground("Session search is unavailable.");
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
        />
      )}
    </UpdateMenu>
  );
}
