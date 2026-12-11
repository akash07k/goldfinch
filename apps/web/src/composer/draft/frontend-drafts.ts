import { createContext, useContext } from "react";
import { randomId } from "../../platform/random-id";
import { claimFrontendIdentity } from "./frontend-identity";
import { createLocalDrafts } from "./local-drafts";
import { draftBackend } from "./draft-backend";
import { createDraftCoordinator } from "./draft-coordination";
import { hasDesktop } from "../../platform/desktop-detection";

type FrontendDrafts = {
  store?: ReturnType<typeof createLocalDrafts>;
  coordinator?: ReturnType<typeof createDraftCoordinator>;
  coordinationError?: string;
  restorable: boolean;
  warning?: string;
  error?: string;
};

export const frontendDraftsContext = createContext<FrontendDrafts | undefined>(undefined);

export function useFrontendDrafts() {
  const drafts = useContext(frontendDraftsContext);
  if (!drafts) throw new Error("Frontend draft storage has not been initialized.");
  return drafts;
}

export function countDraftsNeedingRecovery(drafts: FrontendDrafts) {
  if (!drafts.store) throw new Error(drafts.error ?? "Local draft storage is unavailable.");
  return drafts.store
    .listOwn("all")
    .filter((selection) => !drafts.restorable || selection.persistence !== "persisted").length;
}

export async function initializeFrontendDrafts(): Promise<FrontendDrafts> {
  let identityStorage: Storage | undefined;
  let warning: string | undefined;
  try {
    identityStorage = hasDesktop() ? window.localStorage : window.sessionStorage;
  } catch (error) {
    warning = `Cannot access frontend identity storage: ${error instanceof Error ? error.message : String(error)}`;
  }
  const identity = identityStorage
    ? await claimFrontendIdentity(identityStorage, navigator.locks)
    : { id: randomId(), restorable: false };
  warning ??= "warning" in identity ? identity.warning : undefined;
  try {
    const backend = draftBackend();
    const store = createLocalDrafts(window.localStorage, backend, identity.id);
    let coordinator: ReturnType<typeof createDraftCoordinator> | undefined;
    let coordinationError: string | undefined;
    try {
      coordinator = createDraftCoordinator(
        store,
        identity.id,
        new BroadcastChannel(`goldfinch:draft-coordination:${backend}`),
      );
    } catch (error) {
      coordinationError = `Cannot coordinate with other frontends: ${error instanceof Error ? error.message : String(error)}`;
    }
    return {
      store,
      coordinator,
      coordinationError,
      restorable: identity.restorable,
      warning,
    };
  } catch (error) {
    return {
      restorable: identity.restorable,
      warning,
      error: `Cannot access local draft storage: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
