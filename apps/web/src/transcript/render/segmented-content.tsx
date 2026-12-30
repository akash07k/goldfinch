import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/code-block";

const segmentSize = 12000;

function boundary(text: string, offset: number) {
  if (offset > 0 && offset < text.length) {
    const previous = text.charCodeAt(offset - 1);
    const next = text.charCodeAt(offset);
    if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff)
      return offset - 1;
  }
  return Math.min(offset, text.length);
}

export function SegmentedContent({
  value,
  copyValue = value,
  label,
  title,
  landmark = true,
  smallContent,
}: {
  value: string;
  copyValue?: string;
  label: string;
  title?: string;
  landmark?: boolean;
  smallContent?: (visibleText: string) => ReactNode;
}) {
  const [selected, setSelected] = useState(0);
  const [segmented, setSegmented] = useState(() => value.length > segmentSize);
  const focusSegment = useRef(false);
  const next = useRef<HTMLButtonElement>(null);
  const count = Math.ceil(value.length / segmentSize);
  const index = Math.min(selected, Math.max(0, count - 1));
  useLayoutEffect(() => {
    if (segmented && focusSegment.current) {
      focusSegment.current = false;
      next.current?.focus();
    }
  }, [segmented]);
  if (!segmented || count <= 1) {
    const preview = value.slice(0, boundary(value, segmentSize));
    return (
      <div>
        {smallContent ? (
          smallContent(preview)
        ) : (
          <CopyableCodeBlock
            size="sm"
            wrap
            value={preview}
            copyValue={copyValue}
            label={label}
            title={title}
            landmark={landmark}
          />
        )}
        {count > 1 && (
          <>
            <p>Additional content is available in segments.</p>
            <Button
              type="button"
              onClick={(event) => {
                focusSegment.current = document.activeElement === event.currentTarget;
                setSegmented(true);
              }}
            >
              Show segments
            </Button>
          </>
        )}
      </div>
    );
  }

  const start = boundary(value, index * segmentSize);
  const end = boundary(value, (index + 1) * segmentSize);
  return (
    <div>
      <p>Large content is shown as plain text in segments. Copy includes the complete text.</p>
      <CopyableCodeBlock
        size="sm"
        wrap
        value={value.slice(start, end)}
        copyValue={copyValue}
        label={label}
        title={title}
        landmark={landmark}
      />
      <div>
        <Button
          type="button"
          variant="ghost"
          aria-label={`Previous segment in ${label}`}
          aria-disabled={index === 0}
          onClick={() => setSelected(Math.max(0, index - 1))}
        >
          Previous segment
        </Button>
        <span aria-live="polite" aria-atomic="true">
          Segment {index + 1} of {count}
        </span>
        <Button
          ref={next}
          type="button"
          variant="ghost"
          aria-label={`Next segment in ${label}`}
          aria-disabled={index === count - 1}
          onClick={() => setSelected(Math.min(count - 1, index + 1))}
        >
          Next segment
        </Button>
      </div>
    </div>
  );
}
