import { HttpError } from "../../platform/http";

export function providerFailureText(error: unknown, fallback: string) {
  return error instanceof HttpError && error.code === "provider-busy" ? error.message : fallback;
}
