import { expect, it } from "vite-plus/test";
import {
  validatePackageInspection,
  validatePackageManagerRequest,
  validatePackageOperation,
} from "./package-manager.js";

it("accepts scoped package actions and rejects malformed updates", () => {
  const target = { scope: "project", project: { kind: "folder", cwd: "C:\\project" } };
  expect(
    validatePackageManagerRequest({
      action: "install",
      target,
      revision: "revision",
      source: "npm:example",
    }),
  ).toMatchObject({ action: "install", target });
  expect(() =>
    validatePackageManagerRequest({
      action: "update",
      target: { scope: "project" },
      revision: "r",
    }),
  ).toThrow();
  expect(() =>
    validatePackageManagerRequest({
      action: "update",
      target: { scope: "global" },
      revision: "r",
      source: "npm:example",
    }),
  ).toThrow();
});

it("validates inspection and operation states", () => {
  expect(
    validatePackageInspection({
      target: { scope: "global" },
      projectTrusted: null,
      revision: "revision",
      offline: true,
      packages: [{ source: "./example", scope: "user", filtered: true }],
    }).packages,
  ).toHaveLength(1);
  expect(
    validatePackageOperation({
      id: "operation",
      action: "update",
      status: "running",
      message: "",
      progress: [],
    }).status,
  ).toBe("running");
  expect(
    validatePackageOperation({
      id: "operation",
      action: "update",
      status: "uncertain",
      message: "Other updates may still be running.",
      progress: [],
    }).status,
  ).toBe("uncertain");
  expect(() =>
    validatePackageOperation({ id: "operation", action: "update", status: "saved" }),
  ).toThrow();
});
