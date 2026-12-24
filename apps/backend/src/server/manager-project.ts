import type { PackageManagerRequest } from "contracts";
import type { createConversation } from "../pi/conversation/conversation";
import { SessionSelectionUnavailableError } from "../pi/conversation/messaging/conversation-commands";

type Conversation = Pick<
  ReturnType<typeof createConversation>,
  "assertAdmission" | "hasRetained" | "snapshot" | "mcpSessionTrust"
>;
type Target = PackageManagerRequest["target"];
type SelectedView = (controller: string | undefined) => string | null | undefined;

export class ManagerSelectionChangedError extends Error {
  constructor(name: string) {
    super(`The selected conversation changed. Reload the ${name}.`);
  }
}

export function managerProject(
  conversation: Conversation,
  target: Target,
  controller: string | undefined,
  selectedView: SelectedView | undefined,
  name: string,
) {
  const changed = () => new ManagerSelectionChangedError(name);
  const projectDirectory = () => {
    if (!target.project) return undefined;
    if (target.project.kind === "folder") return target.project.cwd;
    const id = target.project.sessionId;
    const current = conversation.snapshot().session;
    const selected = selectedView ? selectedView(controller) : current?.sessionId;
    if (selected !== id || (!conversation.hasRetained(id) && current?.sessionId !== id))
      throw changed();
    const session = conversation.snapshot(id).session;
    if (!session) throw changed();
    return session.cwd;
  };
  const guard = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      if (error instanceof SessionSelectionUnavailableError) throw changed();
      throw error;
    }
  };
  conversation.assertAdmission();
  const cwd = projectDirectory();
  const sessionId = target.project?.kind === "selected" ? target.project.sessionId : undefined;
  const session = sessionId ? guard(() => conversation.mcpSessionTrust(sessionId)) : undefined;
  // Ignores which conversation is shown, so finished file changes can still be saved.
  const assertSaveable = () => {
    conversation.assertAdmission();
    guard(() => session?.assertCurrent());
  };
  const assertCurrent = () => {
    assertSaveable();
    if (projectDirectory() !== cwd) throw changed();
  };
  return {
    cwd,
    sessionId,
    assertSaveable,
    assertCurrent,
    sessionTrust: () => {
      assertCurrent();
      return session?.decision;
    },
  };
}
