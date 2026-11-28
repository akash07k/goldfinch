import { StrictMode } from "react";
import { createRoot as createReactRoot, type Root } from "react-dom/client";
import type { ConversationSelection } from "contracts";
import { frontendDraftsContext } from "../composer/draft/frontend-drafts";
import { createLocalDrafts } from "../composer/draft/local-drafts";
import { memoryStorage } from "./memory-storage";

export type DraftTestRoot = Root & {
  storage: Storage;
  store: ReturnType<typeof createLocalDrafts>;
};

export function createDraftRoot(
  container: Element,
  initial: ConversationSelection[] = [],
  strict = false,
): DraftTestRoot {
  const root = createReactRoot(container);
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "backend", "frontend");
  for (const selection of initial) store.save(selection);
  return {
    storage,
    store,
    render(children) {
      const wrapped = (
        <frontendDraftsContext.Provider value={{ store, restorable: true }}>
          {children}
        </frontendDraftsContext.Provider>
      );
      root.render(strict ? <StrictMode>{wrapped}</StrictMode> : wrapped);
    },
    unmount: () => root.unmount(),
  };
}
