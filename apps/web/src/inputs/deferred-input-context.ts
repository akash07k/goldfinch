import { createContext, useContext } from "react";

export type PendingInput = {
  sessionId: string;
  id: string;
  resume: () => void;
  mcpAuthorizationUrl?: string;
};
type DeferredInput = {
  pending?: PendingInput;
  register: (input: PendingInput) => () => void;
};

export const deferredInput = createContext<DeferredInput | undefined>(undefined);

export function useDeferredInput() {
  return useContext(deferredInput);
}
