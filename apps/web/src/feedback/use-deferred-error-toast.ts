import { useDeferredToast } from "./use-deferred-toast";

export function useDeferredErrorToast(record = true) {
  return useDeferredToast("error", record);
}
