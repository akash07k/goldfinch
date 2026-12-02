import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toastForeground } from "../../feedback/foreground-toast";
import { checkUpdates, downloadUpdate, installUpdate } from "../../platform/platform";

type Update = { version: string; downloaded: boolean };

export function UpdateSettings({
  available,
  unsavedSettings,
  installUnavailableReason,
}: {
  available: boolean;
  unsavedSettings: boolean;
  installUnavailableReason?: string;
}) {
  const [update, setUpdate] = useState<Update>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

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
        const result = await checkUpdates();
        if (result.status === "available") {
          setUpdate({ version: result.version, downloaded: false });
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
      <h2 id="update-settings-heading">Updates</h2>
      <p>Updates come from public GitHub Releases and do not require a GitHub account.</p>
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
    </section>
  );
}
