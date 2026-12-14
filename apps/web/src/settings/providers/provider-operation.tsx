import { useEffect, useId, useRef, type Ref } from "react";
import type { ProviderSetupAction, ProviderSetupState } from "contracts";
import { Button } from "@/components/ui/button";
import { ProviderNotices, ProviderPrompt } from "./provider-interaction";
import { providerStatus } from "./provider-status";

type Flow = NonNullable<ProviderSetupState["flow"]>;
type Provider = ProviderSetupState["providers"][number];

export function ProviderOperation({
  flow,
  name,
  provider,
  busy,
  promptArea,
  noticeArea,
  cancel,
  act,
  openUrl,
}: {
  flow: Flow;
  name?: string;
  provider?: Provider;
  busy: boolean;
  promptArea: Ref<HTMLDivElement>;
  noticeArea: Ref<HTMLDivElement>;
  cancel: Ref<HTMLButtonElement>;
  act: (action: ProviderSetupAction) => Promise<boolean>;
  openUrl: (url: string) => void;
}) {
  const working = flow.status === "working";
  const prompt = flow.prompt;
  const deviceCode = flow.notices.findLast((notice) => notice.type === "device_code");
  const promptId = prompt?.id;
  const deviceCodeValue = deviceCode?.userCode;
  const verificationUri = deviceCode?.verificationUri;
  const codeRef = useRef<HTMLParagraphElement>(null);
  const focusedCode = useRef("");
  const noticePrefix = useId();
  const latestCodeIndex = flow.notices.findLastIndex((notice) => notice.type === "device_code");
  const describedBy =
    flow.notices
      .flatMap((notice, index) =>
        (notice.type === "auth_url" && notice.instructions) ||
        (notice.type === "device_code" && index === latestCodeIndex) ||
        notice.type === "info"
          ? [`${noticePrefix}-${index}`]
          : [],
      )
      .join(" ") || undefined;

  useEffect(() => {
    if (!working || promptId || deviceCodeValue === undefined || verificationUri === undefined)
      return;
    const identity = JSON.stringify([flow.id, verificationUri, deviceCodeValue]);
    if (focusedCode.current === identity) return;
    const code = codeRef.current;
    if (!code || !document.hasFocus()) {
      focusedCode.current = identity;
      return;
    }
    const previous = document.activeElement;
    const dialog = code.closest('[role="dialog"]');
    const title = dialog?.querySelector('[data-slot="dialog-title"]');
    const operation = code.closest('[aria-label="Provider operation"]');
    if (
      previous !== document.body &&
      previous !== dialog &&
      previous !== title &&
      !operation?.contains(previous)
    ) {
      focusedCode.current = identity;
      return;
    }
    const frame = requestAnimationFrame(() => {
      focusedCode.current = identity;
      if (
        document.hasFocus() &&
        code.isConnected &&
        (document.activeElement === previous ||
          document.activeElement === dialog ||
          ((previous === document.body || previous === dialog) && document.activeElement === title))
      )
        code.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [flow.id, working, promptId, verificationUri, deviceCodeValue]);

  const githubEnterprise =
    flow.provider === "github-copilot" &&
    flow.operation === "oauth" &&
    prompt?.type === "text" &&
    prompt.message === "GitHub Enterprise URL/domain (blank for github.com)";
  return (
    <section aria-label="Provider operation" data-action-shortcuts>
      <p aria-describedby={flow.message ? "provider-error" : undefined}>
        {name ?? flow.provider}: {flow.operation === "logout" ? "Credential removal" : "Sign in"} —{" "}
        {working
          ? prompt
            ? githubEnterprise
              ? "Choose how to sign in."
              : `Waiting for input: ${prompt.message}`
            : "In progress."
          : flow.status === "complete"
            ? "Complete."
            : flow.status === "canceled"
              ? "Canceled."
              : "Failed."}
      </p>
      {flow.message && <p id="provider-error">{flow.message}</p>}
      {flow.operation === "logout" && flow.status === "complete" && provider?.status.configured && (
        <p>After credential removal, {providerStatus(provider.status)}</p>
      )}
      {working && (
        <div ref={noticeArea}>
          <ProviderNotices
            notices={flow.notices}
            openUrl={openUrl}
            deviceCodeRef={codeRef}
            descriptionPrefix={noticePrefix}
          />
        </div>
      )}
      {working && prompt && (
        <div ref={promptArea} data-prompt-id={prompt.id}>
          <ProviderPrompt
            key={prompt.id}
            prompt={prompt}
            busy={busy}
            githubEnterprise={githubEnterprise}
            describedBy={describedBy}
            submit={(value) => act({ type: "respond", id: flow.id, promptId: prompt.id, value })}
          />
        </div>
      )}
      {working && (
        <Button
          type="button"
          ref={cancel}
          variant="outline"
          aria-keyshortcuts="Alt+C"
          disabled={busy}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void act({ type: "cancel", id: flow.id })}
        >
          {flow.operation === "logout" ? "Cancel credential removal" : "Cancel sign-in"}
        </Button>
      )}
    </section>
  );
}
