import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import {
  createRuntimeDiagnosticsReport,
  formatRuntimeDiagnostics,
  type DesktopRuntimeInfo,
  type FoundationStateEvent,
} from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toastForeground } from "../../feedback/foreground-toast";
import type { FeedbackMuteState } from "../../feedback/use-feedback-mute";
import { writeClipboardText } from "../../platform/clipboard";
import type { Connection } from "../../platform/foundation";
import { isRemoteMode } from "../../platform/http";
import { desktopAction, desktopRuntimeInfo, hasDesktop } from "../../platform/platform";
import { modalOpen } from "../../sessions/session-shortcuts";

export function AppInfo({
  state,
  connection,
  desktopAvailable,
  mute,
  controlRef,
}: {
  state?: FoundationStateEvent;
  connection: Connection;
  desktopAvailable: boolean;
  mute: FeedbackMuteState;
  controlRef: Ref<{ open: () => boolean }>;
}) {
  const [open, setOpen] = useState(false);
  const [desktop, setDesktop] = useState<DesktopRuntimeInfo | null>(null);
  const [error, setError] = useState("");
  const request = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const visibleDesktop = desktopAvailable ? desktop : null;
  const report = createRuntimeDiagnosticsReport(state, connection, {
    desktop: visibleDesktop,
    desktopShell: hasDesktop(),
    remote: isRemoteMode(),
    userAgent: navigator.userAgent,
    mute: {
      soundMuted: mute.soundMuted,
      soundSource: mute.soundSource,
      progressSpeechMuted: mute.progressSpeechMuted,
      progressSpeechSource: mute.progressSpeechSource,
    },
  });

  const show = useCallback(() => {
    if (modalOpen()) return false;
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const current = ++request.current;
    setOpen(true);
    setDesktop(null);
    setError("");
    if (desktopAvailable) {
      void desktopRuntimeInfo()
        .then((value) => {
          if (current === request.current) setDesktop(value);
        })
        .catch((failure: unknown) => {
          if (current === request.current)
            setError(
              `Desktop runtime information is unavailable: ${
                failure instanceof Error ? failure.message : String(failure)
              }`,
            );
        });
    }
    return true;
  }, [desktopAvailable]);

  useImperativeHandle(controlRef, () => ({ open: show }), [show]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.altKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.metaKey ||
        event.getModifierState("AltGraph") ||
        (event.key.toLowerCase() !== "i" && event.code !== "KeyI") ||
        modalOpen()
      )
        return;
      event.preventDefault();
      show();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      request.current += 1;
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [show]);

  async function copy() {
    try {
      if (await writeClipboardText(formatRuntimeDiagnostics(report)))
        toastForeground("Runtime diagnostics copied.", "success");
    } catch (failure) {
      toastForeground(
        `Cannot copy runtime diagnostics: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
        "error",
      );
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) request.current += 1;
        setOpen(next);
      }}
    >
      <DialogContent
        initialFocus={title}
        finalFocus={returnFocus}
        showCloseButton={false}
        className="max-h-[calc(100vh-2rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            App Info
          </DialogTitle>
          <DialogDescription>
            Runtime and feedback settings for troubleshooting. Review diagnostics before sharing.
          </DialogDescription>
        </DialogHeader>
        {error && desktopAvailable && <p role="alert">{error}</p>}
        {visibleDesktop?.packageInfoError && (
          <p role="alert">Bundled runtime metadata is unavailable.</p>
        )}
        <h3>Runtime</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Frontend: {report.frontend}</li>
          <li>
            Connection: {report.connection} ({report.connectionMode})
          </li>
        </ul>
        <h3>Desktop</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Version: {report.desktop?.appVersion ?? "Unavailable"}</li>
          <li>Build: {report.desktop?.build ?? "Unavailable"}</li>
          <li>Git revision: {report.desktop?.gitRevision ?? "Unavailable"}</li>
          <li>OS: {report.desktop?.os ?? "Unavailable"}</li>
          <li>Architecture: {report.desktop?.arch ?? "Unavailable"}</li>
          <li>Bundled Bun: {report.desktop?.bunVersion ?? "Unavailable"}</li>
          <li>Bundled Pi: {report.desktop?.piVersion ?? "Unavailable"}</li>
        </ul>
        <h3>Backend</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Version: {report.backend.appVersion ?? "Unavailable"}</li>
          <li>OS: {report.backend.os ?? "Unavailable"}</li>
          <li>Architecture: {report.backend.arch ?? "Unavailable"}</li>
          <li>Bun: {report.backend.bunVersion ?? "Unavailable"}</li>
        </ul>
        <h3>Browser runtime</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Version: {report.webview.version ?? "Unavailable"}</li>
        </ul>
        <h3>Ambient feedback</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Sounds: {mute.soundMuted ? "muted" : "unmuted"} ({mute.soundSource})
          </li>
          <li>
            Progress speech: {mute.progressSpeechMuted ? "muted" : "unmuted"} (
            {mute.progressSpeechSource})
          </li>
        </ul>
        {!visibleDesktop?.localLogsAvailable && <p>Local desktop run logs are unavailable.</p>}
        <DialogFooter showCloseButton>
          <Button type="button" onClick={() => void copy()}>
            Copy diagnostics
          </Button>
          <Button
            type="button"
            disabled={!visibleDesktop?.localLogsAvailable}
            onClick={() =>
              void desktopAction("open-logs").catch((failure: unknown) =>
                toastForeground(
                  `Cannot open logs: ${failure instanceof Error ? failure.message : String(failure)}`,
                  "error",
                ),
              )
            }
          >
            Open logs
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
