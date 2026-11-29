import type { ProviderDefaultsState } from "contracts";

type Pair = ProviderDefaultsState["global"];
type Slot = Pair["provider"];

function slot(value: Slot) {
  if (value.invalid) return `Invalid value in ${value.source} settings`;
  if (value.source === "none") return "Not set";
  return `${value.value} (${value.source})`;
}

function PairSummary({ title, pair }: { title: string; pair: Pair }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl>
        <dt>Provider</dt>
        <dd>{slot(pair.provider)}</dd>
        <dt>Model</dt>
        <dd>{slot(pair.model)}</dd>
      </dl>
    </section>
  );
}

function scopeSummary(scope: ProviderDefaultsState["enabledModels"]) {
  if (!scope) return "Unknown until project trust is decided.";
  if (scope.invalid) return `Invalid enabled-model scope in ${scope.source} settings.`;
  if (!scope.value?.length) return "No enabled-model restriction.";
  return `${scope.source} scope: ${scope.value.join(", ")}`;
}

function ScopeWarning({
  assessment,
  subject,
}: {
  assessment: ProviderDefaultsState["effectiveScope"] | undefined;
  subject: string;
}) {
  if (assessment === "excluded")
    return (
      <p>
        {subject} does not match the enabled-model scope. Pi may choose a scoped model instead, or
        fall back when no patterns match.
      </p>
    );
  if (assessment === "unavailable")
    return <p>{subject} is unavailable, so its scope match cannot be determined.</p>;
  if (assessment === "unknown")
    return <p>{subject} could not be checked against the enabled-model scope.</p>;
  return null;
}

export function ProviderDefaultsSummary({ state }: { state: ProviderDefaultsState }) {
  const effective = state.effective;
  const effectiveTrust =
    state.automaticTrustPolicy === null
      ? state.projectTrust
      : state.automaticTrustPolicy === "always";
  const contextMatches =
    state.modelContext !== "setup" &&
    effectiveTrust === (state.modelContext === "trusted-conversation");
  const model =
    effective?.provider.value && effective.model.value
      ? state.models.find(
          (item) => item.provider === effective.provider.value && item.id === effective.model.value,
        )
      : undefined;
  return (
    <>
      <p>Global settings: {state.globalPath}</p>
      {state.projectPath && <p>Project settings: {state.projectPath}</p>}
      {state.modelContext === "setup" ? (
        <p>
          This catalog may omit models supplied by Pi extensions. Open a conversation for the
          project and reload defaults to check its models and scope.
        </p>
      ) : (
        <p>
          Models reflect an open conversation and its loaded extensions. Future conversations may
          use different project resources or provider state.
        </p>
      )}
      <PairSummary title="Saved global default" pair={state.global} />
      {state.project && <PairSummary title="Saved project default" pair={state.project} />}
      {state.projectCwd && (
        <p>
          {state.automaticTrustPolicy
            ? `Pi's global trust policy is ${state.automaticTrustPolicy}; future conversations ${state.automaticTrustPolicy === "always" ? "will trust" : "will not trust"} project resources unless a saved decision overrides it.`
            : state.projectTrust === null
              ? "Project trust is undecided. Pi may ask for trust when starting a conversation."
              : state.projectTrust
                ? "Project settings can apply when starting a conversation."
                : "Pi will ignore project settings while this project is untrusted."}{" "}
          Saving does not change trust.
        </p>
      )}
      {effective ? (
        <PairSummary title="Effective default" pair={effective} />
      ) : (
        <>
          <p>The effective default depends on the future trust decision.</p>
          {state.effectiveIfTrusted && (
            <PairSummary title="Default if trusted" pair={state.effectiveIfTrusted} />
          )}
          <PairSummary title="Default if untrusted" pair={state.global} />
        </>
      )}
      {state.target.scope === "global" &&
        state.project &&
        (state.project.provider.source === "project" ||
          state.project.model.source === "project") && (
          <p>A trusted project override can prevent the global default from being used.</p>
        )}
      <p>Enabled models: {scopeSummary(state.enabledModels)}</p>
      {!state.effective && state.scopeIfTrusted && (
        <p>If trusted, enabled models: {scopeSummary(state.scopeIfTrusted)}</p>
      )}
      {!state.effective && (
        <>
          {state.effectiveIfTrusted?.provider.value && state.effectiveIfTrusted.model.value && (
            <ScopeWarning
              assessment={state.effectiveScopeIfTrusted}
              subject="If trusted, the default"
            />
          )}
          {state.global.provider.value && state.global.model.value && (
            <ScopeWarning
              assessment={state.effectiveScopeIfUntrusted}
              subject="If untrusted, the default"
            />
          )}
        </>
      )}
      {effective?.provider.value && effective.model.value && (
        <ScopeWarning assessment={state.effectiveScope} subject="The effective default" />
      )}
      {contextMatches && effective?.provider.value && effective.model.value && !model && (
        <p>The effective default is not in the current Pi model catalog.</p>
      )}
      {contextMatches && model && !model.available && (
        <p>The effective default is not currently available. Check provider configuration.</p>
      )}
    </>
  );
}
