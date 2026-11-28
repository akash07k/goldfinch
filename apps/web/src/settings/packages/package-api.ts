import {
  validatePackageInspection,
  validatePackageManagerRequest,
  validatePackageOperation,
  type PackageManagerRequest,
} from "contracts";
import { postJson, requestJson } from "../../platform/http";

type Target = PackageManagerRequest["target"];
type Mutation = Exclude<PackageManagerRequest, { action: "inspect" }>;

export async function inspectPackages(target: Target) {
  return validatePackageInspection(
    await requestJson(
      "/api/settings/packages",
      "Cannot inspect Pi packages",
      postJson(validatePackageManagerRequest({ action: "inspect", target })),
    ),
  );
}

export async function startPackageOperation(request: Mutation) {
  const operation = validatePackageOperation(
    await requestJson(
      "/api/settings/packages",
      "Cannot start Pi package operation",
      postJson(validatePackageManagerRequest(request)),
    ),
  );
  if (operation.action !== request.action || operation.status !== "running")
    throw new Error("Cannot confirm which Pi package operation was started.");
  return operation;
}

export async function readPackageOperation() {
  const result = await requestJson(
    "/api/settings/package-operation",
    "Cannot read Pi package operation",
  );
  if (!result || typeof result !== "object" || !("operation" in result))
    throw new Error("Cannot confirm the Pi package operation state.");
  return result.operation === null ? null : validatePackageOperation(result.operation);
}
