import type { ConversationSelection, ConversationState, OpenConversation } from "contracts";
import { toastForeground } from "../feedback/foreground-toast";
import { renameSession } from "../sessions/navigation/session-discovery";
import type { DeletionTarget } from "../sessions/recovery/session-delete";
import { modalOpen } from "../sessions/session-shortcuts";

export type SessionTreeControl = {
  search: () => boolean;
  focus: () => boolean;
  rename: (cwd: string, sessionFile: string, value?: string) => boolean;
  delete: (target: DeletionTarget) => boolean;
};

export function navigationCommand(
  id: string,
  control: "new" | "resume" | "name" | "delete",
  argument: string | undefined,
  canPresent: () => boolean,
  context: {
    session: ConversationState["session"];
    selection: ConversationSelection | null | undefined;
    canSwitch: boolean;
    tree: SessionTreeControl | null;
    newSession: () => void;
    switchSession: (target: OpenConversation) => Promise<boolean>;
  },
) {
  if (argument && control !== "name" && control !== "new")
    return Promise.reject(new Error(`/${control} takes no arguments.`));
  const { session, selection, canSwitch, tree } = context;
  if (id !== session?.sessionId || !canPresent() || !canSwitch || modalOpen()) return false;
  if (control === "resume") return tree?.search() ?? false;
  if (!selection) return false;
  if (control === "delete")
    return (
      tree?.delete({
        cwd: selection.cwd,
        sessionFile: selection.sessionFile,
        sessionId: id,
        label: session.name || "Untitled session",
      }) ?? false
    );
  if (control === "name") {
    const { cwd, sessionFile } = selection;
    if (!argument) return tree?.rename(cwd, sessionFile) ?? false;
    return renameSession({ cwd, sessionFile, name: argument }).then(() => {
      toastForeground("Session renamed.", "success");
    });
  }
  if (argument) {
    void context.switchSession({ cwd: selection.cwd, name: argument });
    return true;
  }
  context.newSession();
  return true;
}
