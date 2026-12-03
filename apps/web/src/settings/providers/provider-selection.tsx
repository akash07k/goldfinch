import type { ReactNode, Ref } from "react";
import type { ProviderSetupAction, ProviderSetupState } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { LlamaRecoveryDialog } from "./llama-recovery-dialog";
import { ProviderCredentialRemoval } from "./provider-credential-removal";
import type { ProviderEditorStart } from "./editor/provider-editor";
import { providerSelectClass } from "./provider-interaction";
import { hasStoredCredential, providerStatus } from "./provider-status";

type Provider = ProviderSetupState["providers"][number];

function signInLabel(method: Provider["methods"][number]) {
  const name = method.name.trim();
  if (method.type === "api_key") {
    return !name || /^(?:use )?api key$/i.test(name)
      ? "Sign in with API key"
      : `Sign in with API key (${name})`;
  }
  if (!name) return "Sign in with an account";
  return /^sign in\b/i.test(name) ? `${name} (account)` : `Sign in with an account (${name})`;
}

export function ProviderSelection({
  providers,
  providerId,
  provider,
  working,
  unavailable,
  selection,
  methods,
  editorButton,
  returnFocus,
  editorStart,
  back,
  select,
  edit,
  act,
  llamaRefresh,
}: {
  providers: Provider[];
  providerId: string;
  provider?: Provider;
  working: boolean;
  unavailable: boolean;
  selection: Ref<HTMLSelectElement>;
  methods: Ref<HTMLDivElement>;
  editorButton: Ref<HTMLButtonElement>;
  returnFocus: Ref<HTMLButtonElement>;
  editorStart: ProviderEditorStart;
  back: () => void;
  select: (id: string) => void;
  edit: (start: ProviderEditorStart) => void;
  act: (action: ProviderSetupAction) => void;
  llamaRefresh?: ReactNode;
}) {
  return (
    <FieldGroup>
      {!working && (
        <Button type="button" variant="outline" onClick={back}>
          Back to providers
        </Button>
      )}
      <Field>
        <FieldLabel htmlFor="provider-selection">Provider</FieldLabel>
        <NativeSelect
          ref={selection}
          id="provider-selection"
          className={providerSelectClass}
          value={providerId}
          disabled={working}
          onChange={(event) => select(event.currentTarget.value)}
        >
          <option value="">Choose a provider</option>
          {providers.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.id})
            </option>
          ))}
        </NativeSelect>
        {provider && <FieldDescription>{providerStatus(provider.status)}</FieldDescription>}
        {provider && hasStoredCredential(provider) && provider.status.source !== "stored" && (
          <FieldDescription>
            A stored credential exists; its status is unconfirmed.
          </FieldDescription>
        )}
        {provider?.unregistered && (
          <FieldDescription>Pi has not registered this provider.</FieldDescription>
        )}
      </Field>
      {provider && !working && (
        <section aria-labelledby="provider-authentication-heading">
          <h3 id="provider-authentication-heading">Authentication</h3>
          <div ref={methods} className="flex flex-wrap gap-2">
            {provider.methods.map((method) => (
              <Button
                key={method.type}
                type="button"
                disabled={unavailable}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={() => act({ type: "login", provider: provider.id, method: method.type })}
              >
                {hasStoredCredential(provider)
                  ? `Replace or switch: ${signInLabel(method)}`
                  : signInLabel(method)}
              </Button>
            ))}
            {hasStoredCredential(provider) && (
              <ProviderCredentialRemoval
                key={provider.id}
                name={provider.name}
                id={provider.id}
                unavailable={unavailable}
                onRemove={() => act({ type: "logout", provider: provider.id })}
              />
            )}
            {provider.status.configured && provider.status.source !== "stored" && (
              <p>A stored credential can take precedence over this source without changing it.</p>
            )}
            {!provider.methods.length && (
              <p>
                This provider has no supported sign-in method here. Use the provider and model
                editor or configure it in Pi if needed.
              </p>
            )}
          </div>
        </section>
      )}
      {provider ? (
        <section aria-labelledby="provider-configuration-heading">
          <h3 id="provider-configuration-heading">Models and configuration</h3>
          <Button
            ref={editorButton}
            type="button"
            variant="outline"
            disabled={unavailable}
            onClick={() => edit("overview")}
          >
            Edit providers and models
          </Button>
          {provider.id === "llama.cpp" && (
            <>
              <LlamaRecoveryDialog disabled={unavailable} />
              {llamaRefresh}
            </>
          )}
          {provider.hasDefinition && (
            <Button
              ref={editorStart === "remove-provider" ? returnFocus : undefined}
              type="button"
              variant="outline"
              disabled={unavailable}
              onClick={() => edit("remove-provider")}
            >
              Remove provider definition
            </Button>
          )}
        </section>
      ) : (
        <Button
          ref={editorStart === "new-provider" ? returnFocus : undefined}
          type="button"
          variant="outline"
          disabled={unavailable}
          onClick={() => edit("new-provider")}
        >
          Add independent provider
        </Button>
      )}
    </FieldGroup>
  );
}
