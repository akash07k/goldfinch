import { useEffect, useRef, useState, type Ref } from "react";
import type { ProviderSetupState } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastFrontend } from "../../feedback/frontend-toast";
import { toastForeground } from "../../feedback/foreground-toast";
import { writeClipboardText } from "../../platform/clipboard";

type Flow = NonNullable<ProviderSetupState["flow"]>;
type Prompt = NonNullable<Flow["prompt"]>;
export const providerSelectClass =
  "w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export function ProviderPrompt({
  prompt,
  busy,
  githubEnterprise = false,
  describedBy,
  submit,
}: {
  prompt: Prompt;
  busy: boolean;
  githubEnterprise?: boolean;
  describedBy?: string;
  submit: (value: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState("");
  const [showEnterprise, setShowEnterprise] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const defaultSignIn = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const required = prompt.type !== "select" && prompt.required === true;
  const inputDescription =
    [describedBy, error ? "provider-answer-error" : undefined].filter(Boolean).join(" ") ||
    undefined;

  useEffect(() => {
    // Collapsing the URL field leaves focus on its toggle, so Enter cannot start sign-in.
    if (githubEnterprise && !showEnterprise && toggled.current) return;
    const field =
      githubEnterprise && !showEnterprise
        ? defaultSignIn.current
        : (input.current ?? select.current);
    if (!field || !document.hasFocus()) return;
    const previous = document.activeElement;
    const dialog = field.closest('[role="dialog"]');
    // Let the dialog finish restoring focus after its old control is removed.
    const frame = requestAnimationFrame(() => {
      if (
        document.hasFocus() &&
        (document.activeElement === previous || document.activeElement === dialog)
      )
        field.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [githubEnterprise, showEnterprise]);

  return (
    <>
      {githubEnterprise && (
        <div className="flex flex-wrap gap-2">
          <Button
            ref={defaultSignIn}
            type="button"
            disabled={busy}
            aria-describedby={describedBy}
            onClick={() => {
              if (!busy) void submit("");
            }}
          >
            Continue with github.com
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            aria-expanded={showEnterprise}
            aria-controls={showEnterprise ? "provider-enterprise-prompt" : undefined}
            aria-describedby={describedBy}
            onClick={() => {
              if (busy) return;
              toggled.current = true;
              setShowEnterprise((show) => !show);
            }}
          >
            Enter a custom GitHub Enterprise URL
          </Button>
        </div>
      )}
      {(!githubEnterprise || showEnterprise) && (
        <form
          id={githubEnterprise ? "provider-enterprise-prompt" : undefined}
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            if (required && !value.trim()) {
              const message = "This field is required.";
              setError(message);
              // Focusing the already focused input would not read the error.
              if (document.activeElement === input.current) announceForeground(message);
              else input.current?.focus();
              return;
            }
            const answer = value;
            setError("");
            void submit(answer).then((accepted) => {
              if (accepted) setValue("");
            });
          }}
        >
          <FieldGroup>
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="provider-answer">{prompt.message}</FieldLabel>
              {prompt.type === "select" ? (
                <select
                  ref={select}
                  id="provider-answer"
                  className={providerSelectClass}
                  value={value}
                  required
                  aria-disabled={busy}
                  aria-describedby={inputDescription}
                  onChange={(event) => {
                    if (!busy) setValue(event.currentTarget.value);
                  }}
                >
                  <option value="">Choose an option</option>
                  {prompt.options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                      {option.description ? ` — ${option.description}` : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  ref={input}
                  id="provider-answer"
                  type={
                    prompt.type === "manual_code" || (prompt.type === "secret" && !showKey)
                      ? "password"
                      : "text"
                  }
                  autoComplete="off"
                  value={value}
                  placeholder={prompt.placeholder}
                  readOnly={busy}
                  aria-required={required || undefined}
                  aria-invalid={Boolean(error)}
                  aria-describedby={inputDescription}
                  onChange={(event) => {
                    setValue(event.currentTarget.value);
                    setError("");
                  }}
                />
              )}
              {error && <FieldDescription id="provider-answer-error">{error}</FieldDescription>}
            </Field>
            {prompt.type === "secret" && (
              <Field orientation="horizontal">
                <input
                  id="provider-show-key"
                  type="checkbox"
                  checked={showKey}
                  disabled={busy}
                  onChange={(event) => setShowKey(event.currentTarget.checked)}
                />
                <FieldLabel htmlFor="provider-show-key">Show API key</FieldLabel>
              </Field>
            )}
            <Button
              type="submit"
              aria-keyshortcuts="Alt+S"
              disabled={busy || (prompt.type === "select" && !value)}
            >
              Continue
            </Button>
          </FieldGroup>
        </form>
      )}
    </>
  );
}

export function ProviderNotices({
  notices,
  openUrl,
  deviceCodeRef,
  descriptionPrefix,
}: {
  notices: Flow["notices"];
  openUrl: (url: string) => void;
  deviceCodeRef?: Ref<HTMLParagraphElement>;
  descriptionPrefix?: string;
}) {
  const [copyResult, setCopyResult] = useState<{ value: string; message: string } | null>(null);
  const latestDeviceCode = notices.findLastIndex((notice) => notice.type === "device_code");

  async function copy(value: string, label: "Device code" | "Sign-in URL") {
    setCopyResult(null);
    try {
      if (!(await writeClipboardText(value))) return;
    } catch {
      const message = `Cannot copy the ${label.toLowerCase()}. Copy it manually.`;
      setCopyResult({ value, message });
      toastFrontend(message, "error");
      return;
    }
    toastForeground(`${label} copied.`, "success");
  }

  return (
    <>
      {notices.map((notice, index) => (
        <div key={index}>
          {notice.type === "auth_url" && (
            <>
              {notice.instructions && (
                <p id={descriptionPrefix ? `${descriptionPrefix}-${index}` : undefined}>
                  {notice.instructions}
                </p>
              )}
              <p>Sign-in URL: {notice.url}</p>
              <Button type="button" variant="outline" onClick={() => openUrl(notice.url)}>
                Open sign-in page
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void copy(notice.url, "Sign-in URL")}
              >
                Copy sign-in URL
              </Button>
              {copyResult?.value === notice.url && <p>{copyResult.message}</p>}
            </>
          )}
          {notice.type === "device_code" && (
            <>
              <p
                id={descriptionPrefix ? `${descriptionPrefix}-${index}` : undefined}
                ref={index === latestDeviceCode ? deviceCodeRef : undefined}
                tabIndex={-1}
              >
                Enter this code on the provider page: {notice.userCode}
              </p>
              <p>Sign-in URL: {notice.verificationUri}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => openUrl(notice.verificationUri)}
              >
                Open provider page
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void copy(notice.verificationUri, "Sign-in URL")}
              >
                Copy sign-in URL
              </Button>
              {copyResult?.value === notice.verificationUri && <p>{copyResult.message}</p>}
              {notice.copyCodeOnConfirm !== false && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void copy(notice.userCode, "Device code")}
                >
                  Copy device code
                </Button>
              )}
              {copyResult?.value === notice.userCode && <p>{copyResult.message}</p>}
            </>
          )}
          {(notice.type === "info" || notice.type === "progress") && (
            <p
              id={
                notice.type === "info" && descriptionPrefix
                  ? `${descriptionPrefix}-${index}`
                  : undefined
              }
            >
              {notice.message}
            </p>
          )}
          {notice.type === "info" &&
            notice.links?.map((link) => (
              <Button
                key={link.url}
                type="button"
                variant="outline"
                onClick={() => openUrl(link.url)}
              >
                {link.label ?? "Open provider link"}
              </Button>
            ))}
        </div>
      ))}
    </>
  );
}
