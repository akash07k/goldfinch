import { useEffect, useRef, useState } from "react";
import type { ProviderEditorState } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError } from "../../../platform/http";
import { discoverProviderModels } from "../provider-api";
import { record } from "./provider-editor-values";
import { providerSelectClass } from "../provider-interaction";

type ModelTarget = "custom" | "override";
export type DiscoveredModel = { id: string; name: string };

export function ProviderEditorModels({
  state,
  provider,
  definition,
  busy,
  discovered: initialDiscovered,
  onDiscovered,
  edit,
  remove,
}: {
  state: ProviderEditorState;
  provider: string;
  definition?: Record<string, unknown>;
  busy: boolean;
  discovered?: DiscoveredModel[];
  onDiscovered?: (models?: DiscoveredModel[]) => void;
  edit: (
    target: ModelTarget,
    id: string,
    definition?: Record<string, unknown>,
    name?: string,
  ) => void;
  remove: (target: ModelTarget, id: string) => void;
}) {
  const [selected, setSelected] = useState("");
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState(initialDiscovered);
  const [discoveryError, setDiscoveryError] = useState("");
  const alive = useRef(true);
  const models = state.models.filter((model) => model.provider === provider);
  const custom = Array.isArray(definition?.models) ? definition.models : [];
  const overrides = record(definition?.modelOverrides) ?? {};
  const unavailable = busy || discovering;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function discover() {
    if (unavailable) return;
    setDiscovering(true);
    setDiscovered(undefined);
    onDiscovered?.(undefined);
    setDiscoveryError("");
    try {
      const result = await discoverProviderModels({ revision: state.revision, provider });
      if (!alive.current) return;
      setDiscovered(result.models);
      onDiscovered?.(result.models);
      const count = result.models.length;
      announceForeground(
        count === 0
          ? "No models found."
          : count === 1
            ? "Found 1 model. Review it before adding."
            : `Found ${count} models. Review them before adding.`,
      );
    } catch (reason) {
      if (!alive.current) return;
      const message =
        reason instanceof HttpError &&
        (reason.code === "provider-discovery-failed" || reason.code === "provider-editor-conflict")
          ? reason.message
          : "Cannot discover models. Add them manually.";
      setDiscoveryError(message);
      toastForeground(message, "error");
    } finally {
      if (alive.current) setDiscovering(false);
    }
  }

  return (
    <section aria-label="Provider models">
      <h3>Models</h3>
      <p>
        Changes take effect in an open conversation when you reselect its model. Refreshing the list
        alone does not apply them; active requests are not interrupted.
      </p>
      <Button type="button" disabled={unavailable} onClick={() => edit("custom", "")}>
        Add model manually
      </Button>
      {definition && (
        <>
          <p>
            Discovery sends the resolved credential and headers to this provider's saved endpoint.
            It is optional; discovered models are not saved automatically.
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={unavailable}
            onClick={() => void discover()}
          >
            {discovering ? "Discovering models..." : "Discover models"}
          </Button>
          {discoveryError && <p>{discoveryError}</p>}
          {discovered && (
            <div>
              <h4>Discovered models</h4>
              {discovered.length === 0 ? (
                <p>No models were returned. You can add one manually.</p>
              ) : (
                <ul>
                  {discovered.map((model, index) => (
                    <li key={`${model.id}-${index}`}>
                      {model.name} ({model.id}){" "}
                      {custom.some((value) => {
                        const entry = record(value);
                        return entry?.id === model.id && (entry.type ?? "chat") === "chat";
                      }) ? (
                        "Already added."
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={unavailable}
                          aria-label={`Add discovered model ${model.id}`}
                          onClick={() => edit("custom", model.id, undefined, model.name)}
                        >
                          Add
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      {definition?.models !== undefined && !Array.isArray(definition.models) && (
        <p>Existing model definitions are invalid. Fix them in models.json before editing.</p>
      )}
      {custom.length > 0 && (
        <div>
          <h4>Custom model definitions</h4>
          <ul>
            {custom.map((value, index) => {
              const model = record(value);
              if (!model || typeof model.id !== "string" || !model.id)
                return <li key={index}>Invalid model definition; fix it in models.json.</li>;
              const id = model.id;
              // Actions identify a model by ID: the chat model, otherwise the first match.
              const sameId = custom.filter((other) => record(other)?.id === id);
              const reached =
                sameId.find((other) => (record(other)?.type ?? "chat") === "chat") ?? sameId[0];
              if (value !== reached)
                return (
                  <li key={`${id}-${index}`}>
                    {id} ({typeof model.type === "string" ? model.type : "chat"}); edit this entry
                    in models.json.
                  </li>
                );
              return (
                <li key={`${id}-${index}`}>
                  {typeof model.name === "string" ? model.name : id} ({id}){" "}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={unavailable}
                    aria-label={`Edit custom model ${id}`}
                    onClick={() => edit("custom", id, model)}
                  >
                    Edit
                  </Button>{" "}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={unavailable}
                    aria-label={`Remove custom model ${id}`}
                    onClick={() => remove("custom", id)}
                  >
                    Remove
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {definition?.modelOverrides !== undefined && !record(definition.modelOverrides) && (
        <p>Existing model overrides are invalid. Fix them in models.json before editing.</p>
      )}
      {Object.keys(overrides).length > 0 && (
        <div>
          <h4>Saved model overrides</h4>
          <ul>
            {Object.entries(overrides).map(([id, value]) => {
              const override = record(value);
              return (
                <li key={id}>
                  {id}{" "}
                  {override ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={unavailable}
                        aria-label={`Edit model override ${id}`}
                        onClick={() => edit("override", id, override)}
                      >
                        Edit
                      </Button>{" "}
                      <Button
                        type="button"
                        variant="outline"
                        disabled={unavailable}
                        aria-label={`Remove model override ${id}`}
                        onClick={() => remove("override", id)}
                      >
                        Remove
                      </Button>
                    </>
                  ) : (
                    "Invalid override; fix it in models.json."
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {models.length > 0 && (
        <Field>
          <FieldLabel htmlFor="provider-managed-model">Existing model to override</FieldLabel>
          <select
            id="provider-managed-model"
            className={providerSelectClass}
            value={selected}
            onChange={(event) => setSelected(event.currentTarget.value)}
          >
            <option value="">Choose a model</option>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name} ({model.id})
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            disabled={unavailable || !selected}
            onClick={() => edit("override", selected, record(overrides[selected]))}
          >
            Edit managed model override
          </Button>
        </Field>
      )}
    </section>
  );
}
