import type { Ref } from "react";
import type { ProviderSetupState } from "contracts";
import { Button } from "@/components/ui/button";
import { hasStoredCredential, providerStatus } from "./provider-status";

export function ConfiguredProviders({
  state,
  manage,
}: {
  state: ProviderSetupState;
  manage: (provider: string) => void;
}) {
  const providers = state.providers.filter(
    (provider) =>
      provider.status.configured || hasStoredCredential(provider) || provider.hasDefinition,
  );
  if (!providers.length) return state.configurationError ? null : <p>No configured providers.</p>;
  return (
    <ul>
      {providers.map((provider) => (
        <li key={provider.id}>
          <span>
            {provider.name} ({provider.id}) — {providerStatus(provider.status)}
            {hasStoredCredential(provider) && provider.status.source !== "stored"
              ? " A stored credential exists; its status is unconfirmed."
              : ""}
            {provider.unregistered ? " Pi has not registered this provider." : ""}
            {provider.hasDefinition && !provider.status.configured
              ? " Definition in models.json."
              : ""}
          </span>{" "}
          <Button
            type="button"
            variant="outline"
            data-overview-provider={provider.id}
            aria-label={`Manage ${provider.name} (${provider.id})`}
            onClick={() => manage(provider.id)}
          >
            Manage
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function ProviderOverview({
  state,
  manage,
  add,
  headingRef,
}: {
  state: ProviderSetupState;
  manage: (provider: string) => void;
  add: () => void;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  return (
    <section aria-labelledby="configured-providers-heading">
      <h3 id="configured-providers-heading" ref={headingRef} tabIndex={-1}>
        Configured providers
      </h3>
      <ConfiguredProviders state={state} manage={manage} />
      <Button type="button" data-overview-add onClick={add}>
        Add provider
      </Button>
    </section>
  );
}
