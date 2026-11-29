import type { ReactNode } from "react";
import { SessionReferencesContext, type SessionReferences } from "./session-references";

export function SessionReferencesProvider({
  references,
  children,
}: {
  references: SessionReferences;
  children: ReactNode;
}) {
  return (
    <SessionReferencesContext.Provider value={references}>
      <main>{children}</main>
    </SessionReferencesContext.Provider>
  );
}
