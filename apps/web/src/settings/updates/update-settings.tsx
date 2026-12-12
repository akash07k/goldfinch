import { useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { toastForeground } from "../../feedback/foreground-toast";
import { checkUpdates, downloadUpdate, installUpdate } from "../../platform/platform";
import { ReleaseNotes } from "./release-notes";

type Update = { version: string; notes: string; downloaded: boolean };

export function UpdateSettings({
  available,
  unsavedSettings,
  installUnavailableReason,
  desktopVersion,
  desktopVersionError,
  headingRef,
}: {
  available: boolean;
  unsavedSettings: boolean;
  installUnavailableReason?: string;
  desktopVersion?: string;
  desktopVersionError?: string;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const [update, setUpdate] = useState<Update>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [channel, setChannel] = useState<"installed" | "stable" | "prerelease">("installed");

  async function run(action: "check" | "download" | "install") {
    if (busy) return;
    setBusy(true);
    const progress =
      action === "check"
        ? "Checking for updates..."
        : action === "download"
          ? "Downloading update..."
          : "Starting the Quit process...";
    setMessage(progress);
    toastForeground(progress, "info");
    if (action === "check") setUpdate(undefined);
    try {
      let nextMessage: string;
      if (action === "check") {
        const result = await checkUpdates(
          channel === "installed" ? undefined : channel === "prerelease",
        );
        if (result.status === "available") {
          setUpdate({ version: result.version, notes: result.notes, downloaded: false });
          nextMessage = `Version ${result.version} is available.`;
        } else {
          nextMessage = "Goldfinch is up to date.";
        }
      } else if (action === "download") {
        await downloadUpdate();
        setUpdate((current) => current && { ...current, downloaded: true });
        nextMessage = installUnavailableReason
          ? `Update downloaded. ${installUnavailableReason}`
          : "Update downloaded. Install it when you are ready.";
      } else {
        await installUpdate();
        nextMessage = "Follow the Quit prompts. If you cancel, you can try again.";
      }
      setMessage(nextMessage);
      toastForeground(nextMessage, "info");
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "Unknown error.";
      const nextMessage = `Cannot ${action} update: ${detail}`;
      setMessage(nextMessage);
      toastForeground(nextMessage, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="update-settings-heading">
      <h2 id="update-settings-heading" ref={headingRef} tabIndex={-1}>
        Desktop updates
      </h2>
      {desktopVersion && <p>Desktop version {desktopVersion}</p>}
      {desktopVersionError && <p>Cannot read desktop version: {desktopVersionError}</p>}
      <p>Updates come from public GitHub Releases and do not require a GitHub account.</p>
      <Field>
        <FieldLabel htmlFor="desktop-update-channel">Desktop release channel</FieldLabel>
        <NativeSelect
          id="desktop-update-channel"
          value={channel}
          disabled={!available || busy}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value !== "installed" && value !== "stable" && value !== "prerelease") {
              setMessage("Invalid desktop release channel.");
              toastForeground("Invalid desktop release channel.", "error");
              return;
            }
            setChannel(value);
            setUpdate(undefined);
            setMessage("");
          }}
        >
          <option value="installed">Follow installed version</option>
          <option value="stable">Stable only</option>
          <option value="prerelease">Include prereleases</option>
        </NativeSelect>
        <FieldDescription>
          Following the installed version includes prereleases until a stable version is installed.
        </FieldDescription>
      </Field>
      <Button
        type="button"
        disabled={!available || busy}
        focusableWhenDisabled
        onClick={() => void run("check")}
      >
        Check for updates
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={!available || busy || !update || update.downloaded}
        focusableWhenDisabled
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
          !update?.downloaded ||
          unsavedSettings ||
          Boolean(installUnavailableReason)
        }
        focusableWhenDisabled
        onClick={() => void run("install")}
      >
        Install and restart
      </Button>
      {!available && <p>Update actions are currently unavailable.</p>}
      {installUnavailableReason && <p>{installUnavailableReason}</p>}
      {unsavedSettings && <p>Save or discard unsaved settings before installing an update.</p>}
      {message && <p>{message}</p>}
      {update && <ReleaseNotes notes={update.notes} />}
    </section>
  );
}
