import { useState } from "react";
import { TranscriptMarkdown } from "../transcript/render/transcript-markdown";

export function QuestionContext({
  text,
  label,
  defaultExpanded,
}: {
  text: string;
  label: string;
  defaultExpanded: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  return (
    <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{label}</summary>
      <TranscriptMarkdown text={text} streaming={false} messageLabel={label} />
    </details>
  );
}
