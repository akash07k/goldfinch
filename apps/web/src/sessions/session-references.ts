import { createContext, useContext } from "react";
import type { ConversationState, SessionDiscovery } from "contracts";
import { captureRequestOwner } from "../platform/http";
import { sessionNames, sessionReference } from "./session-names";

type Owned<T> = { value: T; current: () => boolean };

export function createSessionReferences() {
  let conversation: Owned<ConversationState> | undefined;
  let discovery: Owned<SessionDiscovery> | undefined;
  return {
    setConversation(value: ConversationState) {
      conversation = { value, current: captureRequestOwner() };
    },
    setDiscovery(value: SessionDiscovery) {
      discovery = { value, current: captureRequestOwner() };
    },
    capture(sessionId: string) {
      const current = captureRequestOwner();
      return () => {
        if (!current()) return "Unavailable session";
        const names = sessionNames(
          discovery?.current() ? discovery.value : undefined,
          conversation?.current() ? conversation.value : undefined,
        );
        return sessionReference(names, sessionId);
      };
    },
  };
}

export type SessionReferences = ReturnType<typeof createSessionReferences>;
export const SessionReferencesContext = createContext<SessionReferences>(createSessionReferences());

export function useSessionReferences() {
  return useContext(SessionReferencesContext);
}
