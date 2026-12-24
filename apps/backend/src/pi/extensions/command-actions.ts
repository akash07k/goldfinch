import type { AgentSession } from "@earendil-works/pi-coding-agent";

type Bindings = Parameters<AgentSession["bindExtensions"]>[0];

/** Without these, Pi tells extension commands that session changes succeeded when nothing happened. */
export function commandActions(
  session: AgentSession,
  unsupported: (feature: string) => void,
): Pick<Bindings, "commandContextActions" | "shutdownHandler"> {
  const refuse = async (action: string) => {
    unsupported(`action ${action}`);
    return { cancelled: true };
  };
  return {
    commandContextActions: {
      waitForIdle: () => session.waitForIdle(),
      newSession: () => refuse("newSession"),
      fork: () => refuse("fork"),
      navigateTree: () => refuse("navigateTree"),
      switchSession: () => refuse("switchSession"),
      reload: async () => unsupported("action reload"),
    },
    shutdownHandler: () => unsupported("action shutdown"),
  };
}
