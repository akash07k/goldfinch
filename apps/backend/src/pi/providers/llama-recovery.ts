import { randomUUID } from "node:crypto";
import type { LlamaRecoveryAction, LlamaRecoveryState } from "contracts";
import { waitForAbort } from "../wait-for-abort";
import type { HuggingFaceClient, LlamaClient, LlamaRouterModel } from "./builtin/llama";

type Connection = { client: LlamaClient; router: string; endpoint: string };
type Options = {
  connect: () => Promise<Connection>;
  connectHuggingFace: () => Promise<HuggingFaceClient>;
  refresh: (signal: AbortSignal) => Promise<void>;
  run: (operation: () => Promise<void>) => void;
  onOutcome?: (state: LlamaRecoveryState) => void;
};

function safeFailure(error: unknown) {
  if (error instanceof LlamaRecoveryError) return error.message;
  if (error instanceof Error) {
    if (error.message.startsWith("Could not reach llama.cpp server at "))
      return "Cannot reach the llama.cpp router. Check its address and that it is running.";
    if (error.message === "Server is not running in llama.cpp router mode")
      return "The llama.cpp server must run in router mode.";
    if (error.message === "llama.cpp returned an invalid model catalog")
      return "The llama.cpp router returned an invalid model catalog.";
  }
  return "Cannot contact the llama.cpp router. Check its setup and try again.";
}

export class LlamaRecoveryError extends Error {}

function modelsForDisplay(models: LlamaRouterModel[]): LlamaRecoveryState["models"] {
  return models.map((model) => {
    if (!model.id)
      throw new LlamaRecoveryError("The llama.cpp router returned an invalid model catalog.");
    const status = model.status.value;
    return {
      id: model.id,
      status:
        status === "unloaded" ||
        status === "loading" ||
        status === "loaded" ||
        status === "sleeping" ||
        status === "downloading"
          ? status
          : "unknown",
    };
  });
}

