import { validateLlamaRecoveryState, type LlamaRecoveryAction } from "contracts";
import { postJson, requestJson } from "../../platform/http";

export async function loadLlamaRecovery() {
  return validateLlamaRecoveryState(
    await requestJson("/api/providers/llama", "Cannot read llama.cpp recovery"),
  );
}

export async function sendLlamaRecovery(action: LlamaRecoveryAction) {
  return validateLlamaRecoveryState(
    await requestJson("/api/providers/llama", "Cannot start llama.cpp recovery", postJson(action)),
  );
}
