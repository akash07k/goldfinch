import { useLayoutEffect, useRef, useState } from "react";
import type { ProviderEditorAction } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { useProviderEditorDirty } from "./provider-editor-dirty";
import { useProviderEditorFocus } from "./provider-editor-focus";
import { providerSelectClass } from "../provider-interaction";

type SaveProvider = Extract<ProviderEditorAction, { type: "save-provider" }>;
type Fields = SaveProvider["fields"];

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function ProviderEditorProvider({
  revision,
  initialId,
  definition,
  registeredProviders,
  busy,
  saving,
  save,
  cancel,
  onDirtyChange,
}: {
  revision: string;
  initialId: string;
  definition?: Record<string, unknown>;
  registeredProviders: string[];
  busy: boolean;
  saving: boolean;
  save: (action: SaveProvider) => Promise<boolean>;
  cancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [id, setId] = useState(initialId);
  const [name, setName] = useState(text(definition?.name));
  const [baseUrl, setBaseUrl] = useState(text(definition?.baseUrl));
  const [api, setApi] = useState(text(definition?.api));
  const [apiKey, setApiKey] = useState(text(definition?.apiKey));
  const [headers, setHeaders] = useState(JSON.stringify(definition?.headers ?? {}, null, 2));
  const [showSecrets, setShowSecrets] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string }>();
  const first = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const collision = !definition && registeredProviders.includes(id);
  const fixedId = Boolean(definition) || Boolean(initialId);
  useProviderEditorDirty([id, name, baseUrl, api, apiKey, headers], onDirtyChange);

  useProviderEditorFocus(first);
  useLayoutEffect(() => {
    if (error?.field) document.getElementById(error.field)?.focus();
  }, [error]);

  function invalid(field: string, description?: string) {
    const failed = error?.field === field;
    return {
      "aria-invalid": failed || undefined,
      "aria-describedby":
        [description, failed && "provider-editor-error"].filter(Boolean).join(" ") || undefined,
    };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    let field: string | undefined = fixedId ? undefined : "provider-editor-id";
    try {
      if (!id.trim() || id.trim() !== id)
        throw new Error("Enter a provider ID without surrounding spaces.");
      field = "provider-editor-confirm";
      if (collision && !confirmed) throw new Error("Confirm the shared provider identity.");
      const fields: Fields = {};
      if (name !== text(definition?.name)) fields.name = name || null;
      if (baseUrl !== text(definition?.baseUrl)) fields.baseUrl = baseUrl || null;
      if (api !== text(definition?.api)) {
        field = "provider-editor-api";
        if (
          api !== "openai-completions" &&
          api !== "openai-responses" &&
          api !== "anthropic-messages" &&
          api !== "google-generative-ai" &&
          api !== ""
        )
          throw new Error("Choose a supported API type.");
        fields.api = api || null;
      }
      if (apiKey !== text(definition?.apiKey)) fields.apiKey = apiKey || null;
      if (headers !== JSON.stringify(definition?.headers ?? {}, null, 2)) {
        field = "provider-editor-headers";
        let value: unknown;
        try {
          value = JSON.parse(headers);
        } catch {
          throw new Error("Headers must be a JSON object with string values.");
        }
        if (
          !value ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          Object.values(value).some((item) => typeof item !== "string")
        )
          throw new Error("Headers must be a JSON object with string values.");
        const entries: [string, string][] = [];
        for (const [key, item] of Object.entries(value)) {
          if (typeof item !== "string") throw new Error("Headers must contain string values.");
          entries.push([key, item]);
        }
        fields.headers = Object.fromEntries(entries);
      }
      field = undefined;
      setError(undefined);
      if (document.hasFocus() && event.currentTarget.contains(document.activeElement))
        saveButton.current?.focus();
      await save({
        type: "save-provider",
        revision,
        provider: id,
        create: !definition,
        collisionConfirmed: confirmed,
        fields,
      });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Cannot validate the provider.";
      setError({ message, field });
      if (!field) toastForeground(message, "error");
      // Focusing the already focused field would not read its new error.
      else if (document.activeElement?.id === field) announceForeground(message);
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      onChangeCapture={(event) => {
        if (event.target instanceof HTMLElement && event.target.id === error?.field)
          setError(undefined);
      }}
    >
      <FieldGroup>
        <h3>{definition ? "Edit provider definition" : "Add provider definition"}</h3>
        <p>Changes affect Pi and other applications using its shared models.json file.</p>
        <Field>
          <FieldLabel htmlFor="provider-editor-id">Provider ID</FieldLabel>
          <Input
            ref={fixedId ? undefined : first}
            id="provider-editor-id"
            {...invalid("provider-editor-id", "provider-editor-id-description")}
            value={id}
            readOnly={fixedId}
            disabled={saving}
            onChange={(event) => {
              setId(event.currentTarget.value);
              setConfirmed(false);
            }}
          />
          <FieldDescription id="provider-editor-id-description">
            Saved IDs cannot be renamed. Use a new ID for an independent connection.
          </FieldDescription>
        </Field>
        {collision && (
          <Field orientation="horizontal">
            <input
              id="provider-editor-confirm"
              {...invalid("provider-editor-confirm")}
              type="checkbox"
              checked={confirmed}
              disabled={saving}
              onChange={(event) => setConfirmed(event.currentTarget.checked)}
            />
            <FieldLabel htmlFor="provider-editor-confirm">
              I understand this ID shares an existing provider identity.
            </FieldLabel>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="provider-editor-name">Display name</FieldLabel>
          <Input
            ref={fixedId ? first : undefined}
            id="provider-editor-name"
            value={name}
            disabled={saving}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="provider-editor-url">Base URL</FieldLabel>
          <Input
            id="provider-editor-url"
            aria-describedby="provider-editor-url-description"
            value={baseUrl}
            disabled={saving}
            onChange={(event) => setBaseUrl(event.currentTarget.value)}
          />
          <FieldDescription id="provider-editor-url-description">
            Use the endpoint's API base URL, such as http://localhost:1234/v1.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="provider-editor-api">API type</FieldLabel>
          <NativeSelect
            id="provider-editor-api"
            {...invalid("provider-editor-api")}
            className={providerSelectClass}
            value={api}
            disabled={saving}
            onChange={(event) => setApi(event.currentTarget.value)}
          >
            <option value="">Use provider default</option>
            <option value="openai-completions">OpenAI completions compatible</option>
            <option value="openai-responses">OpenAI responses compatible</option>
            <option value="anthropic-messages">Anthropic messages compatible</option>
            <option value="google-generative-ai">Google generative AI compatible</option>
            {api &&
              ![
                "openai-completions",
                "openai-responses",
                "anthropic-messages",
                "google-generative-ai",
              ].includes(api) && <option value={api}>{api} (existing)</option>}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="provider-editor-key">API key or credential reference</FieldLabel>
          <Input
            id="provider-editor-key"
            aria-describedby="provider-editor-key-description"
            type={showSecrets ? "text" : "password"}
            autoComplete="off"
            value={apiKey}
            disabled={saving}
            onChange={(event) => setApiKey(event.currentTarget.value)}
          />
          <FieldDescription id="provider-editor-key-description">
            Pi uses stored auth.json credentials before this key. Some keyless servers accept a
            placeholder such as EMPTY; endpoint behavior varies.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="provider-editor-headers">Headers as a JSON object</FieldLabel>
          {showSecrets ? (
            <Textarea
              id="provider-editor-headers"
              {...invalid("provider-editor-headers")}
              value={headers}
              disabled={saving}
              onChange={(event) => setHeaders(event.currentTarget.value)}
            />
          ) : (
            <Input
              id="provider-editor-headers"
              {...invalid("provider-editor-headers")}
              type="password"
              autoComplete="off"
              value={headers}
              disabled={saving}
              onChange={(event) => setHeaders(event.currentTarget.value)}
            />
          )}
        </Field>
        <Field orientation="horizontal">
          <input
            id="provider-editor-show-secrets"
            type="checkbox"
            checked={showSecrets}
            disabled={saving}
            onChange={(event) => setShowSecrets(event.currentTarget.checked)}
          />
          <FieldLabel htmlFor="provider-editor-show-secrets">Show API key and headers</FieldLabel>
        </Field>
        <p>
          Extensions can override these settings. Their effective source may be unknown in this
          manager.
        </p>
        {error && <p id="provider-editor-error">{error.message}</p>}
        <div className="flex flex-wrap gap-2">
          <Button ref={saveButton} type="submit" aria-keyshortcuts="Alt+S" disabled={busy}>
            Save provider
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-keyshortcuts="Alt+C"
            disabled={busy}
            onClick={cancel}
          >
            Cancel
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
