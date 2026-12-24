import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { toastForeground } from "../../feedback/foreground-toast";
import { checkUpdates, downloadUpdate, installUpdate } from "../../platform/platform";
import { ReleaseNotes } from "./release-notes";

type Update = { version: string; notes: string; downloaded: boolean };

export function UpdateSettings({
  available,
  installUnavailableReason,
  desktopVersion,
  desktopVersionError,
  autoCheck = false,
  onAvailable,
  children,
}: {
  available: boolean;
  installUnavailableReason?: string;
  desktopVersion?: string;
  desktopVersionError?: string;
  autoCheck?: boolean;
  onAvailable?: (available: boolean) => void;
  children?: (content: ReactNode) => ReactNode;
}) {
  const [update, setUpdate] = useState<Update>();
  const [unsupported, setUnsupported] = useState(false);
  const [busy, setBusy] = useState(autoCheck);
  const [message, setMessage] = useState(autoCheck ? "Checking for updates..." : "");
  const [channel, setChannel] = useState<"installed" | "stable" | "prerelease">("installed");
  const running = useRef(false);
  const alive = useRef(false);
  const initialCheck = useRef<ReturnType<typeof checkUpdates>>(undefined);

  function receiveCheck(result: Awaited<ReturnType<typeof checkUpdates>>, automatic: boolean) {
    if (result.status === "unsupported") {
      setUnsupported(true);
      return "Self-updating requires the Velopack portable package.";
    }
    if (result.status !== "available") return "Goldfinch is up to date.";
    setUpdate({ version: result.version, notes: result.notes, downloaded: false });
    onAvailable?.(true);
    if (automatic)
      toastForeground(
        `Desktop version ${result.version} is available. Open Updates to review it.`,
        "info",
        false,
      );
    return `Version ${result.version} is available.`;
  }

  function reportFailure(action: "check" | "download" | "install", error: unknown) {
    const detail =
      error instanceof Error ? error.message : typeof error === "string" ? error : "Unknown error.";
    const attempted = action === "check" ? "check for updates" : `${action} update`;
    const nextMessage = `Cannot ${attempted}: ${detail}`;
    setMessage(nextMessage);
    toastForeground(nextMessage, "error", false);
  }

  async function run(action: "check" | "download" | "install") {
    if (running.current || unsupported) return;
    running.current = true;
    setBusy(true);
    const progress =
      action === "check"
        ? "Checking for updates..."
        : action === "download"
          ? "Downloading update..."
          : "Starting the Quit process...";
    setMessage(progress);
    toastForeground(progress, "info", false);
    if (action === "check") {
      setUpdate(undefined);
      onAvailable?.(false);
    }
    try {
      let nextMessage: string;
      if (action === "check") {
        const result = await checkUpdates(
          channel === "installed" ? undefined : channel === "prerelease",
        );
        if (!alive.current) return;
        nextMessage = receiveCheck(result, false);
      } else if (action === "download") {
        await downloadUpdate();
        if (!alive.current) return;
        setUpdate((current) => current && { ...current, downloaded: true });
        nextMessage = installUnavailableReason
          ? `Update downloaded. ${installUnavailableReason}`
          : "Update downloaded. Install it when you are ready.";
      } else {
        await installUpdate();
        if (!alive.current) return;
        nextMessage = "Follow the Quit prompts. If you cancel, you can try again.";
      }
      setMessage(nextMessage);
      toastForeground(nextMessage, "info", false);
    } catch (error) {
      if (!alive.current) return;
      reportFailure(action, error);
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const receiveStartup = useEffectEvent((result: Awaited<ReturnType<typeof checkUpdates>>) => {
    running.current = false;
    setMessage(receiveCheck(result, true));
    setBusy(false);
  });
  const failStartup = useEffectEvent((error: unknown) => {
    running.current = false;
    reportFailure("check", error);
    setBusy(false);
  });
  const clearAvailable = useEffectEvent(() => onAvailable?.(false));
  useEffect(() => {
    alive.current = true;
    clearAvailable();
    return () => {
      alive.current = false;
      clearAvailable();
    };
  }, []);
  useEffect(() => {
    if (!autoCheck) return;
    let active = true;
    running.current = true;
    initialCheck.current ??= checkUpdates();
    void initialCheck.current.then(
      (result) => {
        if (active) receiveStartup(result);
      },
      (error: unknown) => {
        if (active) failStartup(error);
      },
    );
    return () => {
      active = false;
    };
  }, [autoCheck]);

  const installReasonIds = [
    !available && "update-actions-unavailable",
    installUnavailableReason && "update-install-unavailable",
    unsupported ? "update-message" : !update?.downloaded && "update-download-first",
  ]
    .filter(Boolean)
    .join(" ");

  const content = (
    <section>
      {desktopVersion && <p>Desktop version {desktopVersion}</p>}
      {desktopVersionError && <p>Cannot read desktop version: {desktopVersionError}</p>}
      <p>Updates come from public GitHub Releases and do not require a GitHub account.</p>
      <Field>
        <FieldLabel htmlFor="desktop-update-channel">Desktop release channel</FieldLabel>
        <NativeSelect
          id="desktop-update-channel"
          value={channel}
          disabled={!available || busy || unsupported}
          aria-describedby="desktop-update-channel-description"
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value !== "installed" && value !== "stable" && value !== "prerelease") {
              setMessage("Invalid desktop release channel.");
              toastForeground("Invalid desktop release channel.", "error", false);
              return;
            }
            setChannel(value);
            setUpdate(undefined);
            onAvailable?.(false);
            setMessage("");
          }}
        >
          <option value="installed">Follow installed version</option>
          <option value="stable">Stable only</option>
          <option value="prerelease">Include prereleases</option>
        </NativeSelect>
        <FieldDescription id="desktop-update-channel-description">
          Following the installed version includes prereleases until a stable version is installed.
        </FieldDescription>
      </Field>
      <Button
        type="button"
        disabled={!available || busy || unsupported}
        onClick={() => void run("check")}
      >
        Check for updates
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={!available || busy || unsupported || !update || update.downloaded}
        onClick={() => void run("download")}
      >
        Download update
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={
          !available ||
          busy ||
          unsupported ||
          !update?.downloaded ||
          Boolean(installUnavailableReason)
        }
        aria-describedby={installReasonIds || undefined}
        onClick={() => void run("install")}
      >
        Install and restart
      </Button>
      {!available && (
        <p id="update-actions-unavailable">Update actions are currently unavailable.</p>
      )}
      {installUnavailableReason && (
        <p id="update-install-unavailable">{installUnavailableReason}</p>
      )}
      {!unsupported && !update?.downloaded && (
        <p id="update-download-first">Download an update before installing it.</p>
      )}
      {message && <p id="update-message">{message}</p>}
      {update && <ReleaseNotes notes={update.notes} />}
    </section>
  );
  return children ? children(content) : content;
}
