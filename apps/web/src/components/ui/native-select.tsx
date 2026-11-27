import { useState, type ComponentProps } from "react";

export function NativeSelect({ disabled, ...props }: ComponentProps<"select">) {
  const [wasEnabled, setWasEnabled] = useState(!disabled);
  if (!disabled && !wasEnabled) setWasEnabled(true);

  // Chromium can retain a disabled accessibility state on initially disabled options.
  return <select key={wasEnabled ? "enabled" : "initial"} disabled={disabled} {...props} />;
}
