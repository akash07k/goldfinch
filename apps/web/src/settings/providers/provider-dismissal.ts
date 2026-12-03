import { useLayoutEffect, useRef, type RefObject } from "react";
import type { ProviderSetupAction, ProviderSetupState } from "contracts";
import type { ProviderEditorControl } from "./editor/provider-editor";

type Flow = ProviderSetupState["flow"] | undefined;

export function useProviderDismissal({
  flow,
  editor,
  pending,
  act,
  close,
  returnToSelection,
  inSelection,
  returnToOverview,
  reportPending,
}: {
  flow: Flow;
  editor: RefObject<ProviderEditorControl | null>;
  pending: RefObject<boolean>;
  act: (action: ProviderSetupAction) => Promise<boolean>;
  close: () => void;
  returnToSelection: (focus: boolean) => void;
  inSelection: boolean;
  returnToOverview: () => void;
  reportPending: () => void;
}) {
  const currentFlow = useRef(flow);
  useLayoutEffect(() => {
    currentFlow.current = flow;
  }, [flow]);

  return (reason: "escape" | "close" | "other") => {
    if (reason !== "other" && pending.current) {
      reportPending();
      return;
    }
    const active = currentFlow.current;
    const signingIn = active?.status === "working" && active.operation !== "logout";
    if (reason === "escape" && editor.current && !signingIn) {
      editor.current.back();
      return;
    }
    if (reason === "escape" && inSelection && active?.status !== "working") {
      returnToOverview();
      return;
    }
    async function dismiss() {
      if (reason !== "other" && pending.current) {
        reportPending();
        return false;
      }
      const current = currentFlow.current;
      if (reason !== "other" && current?.status === "working" && current.operation !== "logout") {
        const focused = document.activeElement;
        if (!(await act({ type: "cancel", id: current.id, waitForCompletion: true }))) return false;
        returnToSelection(document.activeElement === focused || !focused?.isConnected);
        return true;
      }
      close();
      return true;
    }
    if (editor.current) editor.current.discardBefore(dismiss);
    else void dismiss();
  };
}
