import { fuzzyFilter } from "@earendil-works/pi-tui/dist/fuzzy.js";
import type { loadModels } from "../../conversation/conversation";

type Model = Awaited<ReturnType<typeof loadModels>>["all"][number];

// Shared so that /model and the model scope find the same models.
export function searchModels(models: Model[], query: string): Model[] {
  return fuzzyFilter(
    models.toSorted((a, b) => (a.rank ?? 0) - (b.rank ?? 0)),
    query,
    (model) => `${model.provider} ${model.provider}/${model.id} ${model.name} ${model.label ?? ""}`,
    (model) => (model.rank ?? 0) * 5,
  );
}
