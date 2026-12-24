import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { OpenConversation } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { prepareConversationImport } from "../../../conversation/conversation";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { HttpError, isRemoteMode } from "../../../platform/http";
import { chooseSessionFile } from "../../../platform/platform";
import { registerQuitDraft } from "../../../platform/quit-draft";
import { pathArgument } from "./session-file-path";
import { modalOpen } from "../../session-shortcuts";
import { BackendFilePath } from "./backend-file-path";

export type SessionImportControl = {
  show: (
    sessionId: string,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => boolean | Promise<void | "canceled">;
};
type Decision =
  | { kind: "path"; answer: (path: string | null) => void }
  | { kind: "confirm"; path: string; answer: (confirmed: boolean) => void };

export function SessionImport({
  sessionId,
  controlRef,
  switchSession,
}: {
  sessionId: string | undefined;
  controlRef: Ref<SessionImportControl>;
  switchSession: (target: OpenConversation) => Promise<boolean>;
}) {
  const [decision, setDecision] = useState<Decision | null>(null);
  const [filePath, setFilePath] = useState("");
  const pending = useRef(false);
  const returnFocus = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const pathInput = useRef<HTMLInputElement>(null);
  const pathSubmit = useRef<HTMLButtonElement>(null);
  const decisionKind = decision?.kind;

  useLayoutEffect(() => {
    if (decisionKind === "path") pathInput.current?.focus();
    else if (decisionKind) title.current?.focus();
  }, [decisionKind]);

  useLayoutEffect(
    () =>
      registerQuitDraft({
        async prepare() {
          if (pending.current) throw new Error("Finish or cancel session import before quitting.");
        },
        async settle() {
          if (pending.current) throw new Error("Finish or cancel session import before quitting.");
        },
      }),
    [],
  );

  function answer(value: boolean | string | null) {
    if (!decision) return;
    setDecision(null);
    if (decision.kind === "path") decision.answer(typeof value === "string" ? value : null);
    else decision.answer(value === true);
  }

  useImperativeHandle(controlRef, () => ({
    show(id, argument, canPresent) {
      if (id !== sessionId || !canPresent() || modalOpen() || pending.current) return false;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      pending.current = true;
      return (async () => {
        try {
          let path: string | null;
          if (argument) path = pathArgument(argument);
          else if (isRemoteMode()) {
            setFilePath("");
            path = await new Promise<string | null>((resolve) =>
              setDecision({ kind: "path", answer: resolve }),
            );
          } else path = await chooseSessionFile("import");
          if (!path) {
            if (argument) throw new Error("Enter an import path.");
            announceForeground("Import canceled.");
            return "canceled" as const;
          }
          if (!canPresent()) throw new Error("The conversation or draft changed.");
          const confirmed = await new Promise<boolean>((resolve) =>
            setDecision({ kind: "confirm", path, answer: resolve }),
          );
          if (!confirmed) {
            announceForeground("Import canceled.");
            return "canceled" as const;
          }
          if (!canPresent()) throw new Error("The conversation or draft changed.");
          let target: Awaited<ReturnType<typeof prepareConversationImport>>;
          announceForeground("Importing session.");
          try {
            target = await prepareConversationImport(id, path);
          } catch (failure) {
            if (failure instanceof HttpError && (failure.status === 400 || failure.status === 409))
              throw failure;
            const detail = failure instanceof Error ? failure.message : String(failure);
            throw new Error(`${detail} Check session storage before retrying.`, { cause: failure });
          }
          if (!canPresent())
            throw new Error(`The conversation or draft changed. Check ${target.sessionFile}.`);
          if (!(await switchSession(target)))
            throw new Error(`Cannot open the import. Check ${target.sessionFile} before retrying.`);
          announceForeground(
            `Import selected from ${path}. Session startup may still be in progress.`,
          );
        } finally {
          pending.current = false;
        }
      })();
    },
  }));

  return (
    <Dialog open={decision !== null} onOpenChange={(open) => !open && answer(false)}>
      <DialogContent
        initialFocus={decision?.kind === "path" ? pathInput : title}
        finalFocus={returnFocus}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            {decision?.kind === "path" ? "Import session from backend" : "Import session?"}
          </DialogTitle>
          <DialogDescription>
            {decision?.kind === "path"
              ? "Choose a session file on the backend machine."
              : `Open ${decision?.kind === "confirm" ? decision.path : ""}${isRemoteMode() ? " on the backend" : ""}? The current session remains available.`}
          </DialogDescription>
        </DialogHeader>
        {decision?.kind === "path" && (
          <BackendFilePath
            input={pathInput}
            submit={pathSubmit}
            path={filePath}
            onChange={setFilePath}
          />
        )}
        <DialogFooter>
          {decision?.kind === "path" ? (
            <Button
              ref={pathSubmit}
              type="button"
              aria-keyshortcuts="Alt+S"
              disabled={!filePath}
              onClick={() => answer(filePath)}
            >
              Continue
            </Button>
          ) : (
            <Button type="button" aria-keyshortcuts="Alt+S" onClick={() => answer(true)}>
              Import session
            </Button>
          )}
          <Button type="button" aria-keyshortcuts="Alt+C" onClick={() => answer(null)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
