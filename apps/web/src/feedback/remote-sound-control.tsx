import { useLayoutEffect, useRef, useState } from "react";

export function RemoteSoundControl({
  blocked,
  enable,
}: {
  blocked: boolean;
  enable: (onEnabled: () => boolean) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(false);
  const restoreFocus = useRef(false);
  const status = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (
      !blocked &&
      enabled &&
      restoreFocus.current &&
      document.hasFocus() &&
      document.activeElement === document.body
    ) {
      restoreFocus.current = false;
      status.current?.focus();
    }
  }, [blocked, enabled]);
  if (blocked)
    return (
      <button
        type="button"
        onClick={(event) => {
          const button = event.currentTarget;
          void enable(() => {
            restoreFocus.current = document.activeElement === button;
            setEnabled(true);
            return restoreFocus.current && document.hasFocus();
          });
        }}
      >
        Enable sounds
      </button>
    );
  return enabled ? (
    <p ref={status} tabIndex={-1}>
      Sounds enabled.
    </p>
  ) : null;
}
