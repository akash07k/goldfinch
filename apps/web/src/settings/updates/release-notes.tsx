import { useState } from "react";
import { toastForeground } from "../../feedback/foreground-toast";
import { hasDesktop, openProviderUrl } from "../../platform/platform";
import { TranscriptMarkdown } from "../../transcript/render/transcript-markdown";

const changelogUrl = "https://github.com/akash07k/goldfinch/blob/main/CHANGELOG.md";

export function ReleaseNotes({ notes }: { notes: string }) {
  const [error, setError] = useState("");

  return (
    <section aria-label="Release notes">
      <h3>Release notes</h3>
      {notes.trim() ? (
        <TranscriptMarkdown text={notes} streaming={false} messageLabel="release notes" />
      ) : (
        <p>Release notes are unavailable for this update.</p>
      )}
      <a
        href={changelogUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-4"
        onClick={(event) => {
          if (!hasDesktop()) return;
          event.preventDefault();
          void openProviderUrl(changelogUrl).catch((failure: unknown) => {
            const message = `Cannot open the changelog: ${failure instanceof Error ? failure.message : String(failure)}`;
            setError(message);
            toastForeground(message, "error", false);
          });
        }}
      >
        View complete changelog
      </a>
      {error && <p>{error}</p>}
    </section>
  );
}
