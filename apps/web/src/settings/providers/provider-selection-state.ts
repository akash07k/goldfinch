import { useEffect, useState } from "react";
import type { ProviderSetupState } from "contracts";
import { announceForeground } from "../../feedback/foreground-announcement";

export function useInitialProvider(initial: string, state: ProviderSetupState | undefined) {
  const [choice, setChoice] = useState<string>();
  const reference = initial.trim().toLowerCase();
  const matches = reference
    ? state?.providers.filter(
        (provider) =>
          provider.id.toLowerCase() === reference || provider.name.toLowerCase() === reference,
      )
    : undefined;
  const message =
    choice === undefined && reference && matches && matches.length !== 1
      ? matches.length
        ? "More than one provider matches. Choose a provider."
        : "No provider matches. Choose another provider."
      : "";
  useEffect(() => {
    if (message) announceForeground(message);
  }, [message]);
  return [choice ?? (matches?.length === 1 ? matches[0].id : ""), setChoice, message] as const;
}
