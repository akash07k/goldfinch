import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { exportConversation } from "../../../conversation/conversation";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError, isRemoteMode } from "../../../platform/http";
import { chooseSessionFile } from "../../../platform/platform";
import { registerQuitDraft } from "../../../platform/quit-draft";
import { pathArgument } from "./session-file-path";
import { modalOpen } from "../../session-shortcuts";
import type { ExportSessionRequest } from "contracts";
import { BackendFilePath } from "./backend-file-path";

type Format = "html" | "jsonl";
type Decision =
  | { kind: "format"; answer: (format: Format | null) => void }
  | { kind: "path"; format: Format; answer: (path: string | null) => void }
  | { kind: "overwrite"; path: string; answer: (confirmed: boolean) => void };
export type SessionExportControl = {
  show: (
    sessionId: string,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => boolean | Promise<void | "canceled">;
};

async function writeExport(request: ExportSessionRequest) {
  announceForeground("Exporting session.");
  try {
    return await exportConversation(request);
  } catch (failure) {
    if (failure instanceof HttpError && failure.code === "export-exists") throw failure;
    const detail = failure instanceof Error ? failure.message : String(failure);
    throw new Error(`${detail} Check the destination before retrying.`, { cause: failure });
  }
}

export function SessionExport({
  sessionId,
  controlRef,
}: {
  sessionId: string | undefined;
  controlRef: Ref<SessionExportControl>;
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
          if (pending.current) throw new Error("Finish or cancel session export before quitting.");
        },
        async settle() {
          if (pending.current) throw new Error("Finish or cancel session export before quitting.");
        },
      }),
    [],
  );

  function answer(value: string | boolean | null) {
    if (!decision) return;
    setDecision(null);
    if (decision.kind === "format")
      decision.answer(value === "html" || value === "jsonl" ? value : null);
    else if (decision.kind === "path") decision.answer(typeof value === "string" ? value : null);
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
          let path = argument ? pathArgument(argument) : undefined;
          let format: Format;
          if (argument && !path) throw new Error("Enter an export path.");
          if (path) {
            const extension = path.toLowerCase();
            if (extension.endsWith(".jsonl")) format = "jsonl";
            else if (extension.endsWith(".html")) format = "html";
            else throw new Error("Use an .html or .jsonl export path.");
          } else {
            const selected = await new Promise<Format | null>((resolve) =>
              setDecision({ kind: "format", answer: resolve }),
            );
            if (!selected) {
              announceForeground("Export canceled.");
              return "canceled" as const;
            }
            format = selected;
            if (!canPresent()) throw new Error("The conversation or draft changed.");
            if (isRemoteMode()) {
              setFilePath("");
              path =
                (await new Promise<string | null>((resolve) =>
                  setDecision({ kind: "path", format, answer: resolve }),
                )) ?? undefined;
            } else path = (await chooseSessionFile(`export-${format}`)) ?? undefined;
            if (!path) {
              announceForeground("Export canceled.");
              return "canceled" as const;
            }
          }
          if (!canPresent()) throw new Error("The conversation or draft changed.");
          const request = { sessionId: id, path, format, overwrite: false };
          let result: string;
          try {
            result = await writeExport(request);
          } catch (failure) {
            if (!(failure instanceof HttpError) || failure.code !== "export-exists") throw failure;
            if (!canPresent()) throw new Error("The conversation or draft changed.");
            const confirmed = await new Promise<boolean>((resolve) =>
              setDecision({ kind: "overwrite", path, answer: resolve }),
            );
            if (!confirmed) {
              announceForeground("Export canceled; the existing file was not changed.");
              return "canceled" as const;
            }
            if (!canPresent()) throw new Error("The conversation or draft changed.");
            result = await writeExport({ ...request, overwrite: true });
          }
          const message = `Selected branch exported to ${result}.`;
          if (canPresent()) announceForeground(message);
          else toastForeground(message, "success");
        } finally {
          pending.current = false;
        }
      })();
    },
  }));

  return (
    <Dialog open={decision !== null} onOpenChange={(open) => !open && answer(null)}>
      <DialogContent
        initialFocus={decision?.kind === "path" ? pathInput : title}
        finalFocus={returnFocus}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            {decision?.kind === "overwrite"
              ? "Replace existing file?"
              : decision?.kind === "path"
                ? "Export session to backend"
                : "Export session"}
          </DialogTitle>
          <DialogDescription>
            {decision?.kind === "overwrite"
              ? `Replace ${decision.path}${isRemoteMode() ? " on the backend" : ""}? This cannot be undone.`
              : decision?.kind === "path"
                ? `Choose a .${decision.format} destination on the backend machine.`
                : "Choose a format for the current branch."}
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
          {decision?.kind === "format" && (
            <>
              <Button type="button" onClick={() => answer("html")}>
                HTML
              </Button>
              <Button type="button" onClick={() => answer("jsonl")}>
                Pi JSONL
              </Button>
            </>
          )}
          {decision?.kind === "overwrite" && (
            <Button type="button" onClick={() => answer(true)}>
              Replace file
            </Button>
          )}
          {decision?.kind === "path" && (
            <Button
              ref={pathSubmit}
              type="button"
              aria-keyshortcuts="Alt+S"
              disabled={!filePath}
              onClick={() => answer(filePath)}
            >
              Export session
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
