import { expect, it } from "bun:test";
import { validateMcpConfigs } from "./mcp-config-validation";

it("accepts Pi server configurations and project overrides without changing them", () => {
  const personal = {
    autoEnableCodemode: true,
    mcpServers: {
      local: { command: "server", args: ["--stdio"], unknown: { preserved: true } },
      remote: {
        url: "https://example.test/mcp",
        auth: { provider: "example" },
        exposure: "codemode-deferred",
      },
    },
  };
  const project = {
    mcpServers: {
      remote: { enabled: false, toolExposure: { "original-name*": "direct" } },
      custom: { url: "http://127.0.0.1:8080/mcp", exposure: "hidden" },
    },
  };
  const before = structuredClone({ personal, project });
  expect(() => validateMcpConfigs(personal, project)).not.toThrow();
  expect({ personal, project }).toEqual(before);
});

it("rejects malformed or invalid Pi configuration", () => {
  for (const config of [
    null,
    { mcpServers: [] },
    { autoEnableCodemode: "yes" },
    { mcpServers: { server: { url: "file:///secret" } } },
    { mcpServers: { server: { command: "run", exposure: "unknown" } } },
    { mcpServers: { server: { command: "run", toolExposure: { x: "unknown" } } } },
    { mcpServers: { server: { url: "http://example.test", auth: { provider: "private" } } } },
    { mcpServers: { "a-b": { command: "one" }, a_b: { command: "two" } } },
  ]) {
    expect(() => validateMcpConfigs(config)).toThrow();
  }
});

it("rejects unsafe or invalid project entries and orphaned overrides", () => {
  const personal = { mcpServers: { remote: { url: "https://example.test" } } };
  for (const project of [
    { mcpServers: { missing: { enabled: false } } },
    { mcpServers: { remote: { enabled: false, description: "not an override" } } },
    { mcpServers: { remote: { enabled: "no" } } },
    { mcpServers: { remote: { url: "https://example.test", auth: { provider: "p" } } } },
    { mcpServers: { "a-b": { command: "one" }, a_b: { command: "two" } } },
  ]) {
    expect(() => validateMcpConfigs(personal, project)).toThrow();
  }
});

it("accepts only Pi-compatible client metadata callback URLs", () => {
  const config = (callbackUrl: string) => ({
    mcpServers: {
      remote: {
        url: "https://example.test",
        oauth: { clientRegistration: "cimd", callbackUrl },
      },
    },
  });
  expect(() => validateMcpConfigs(config("http://127.0.0.1:3333/callback"))).not.toThrow();
  expect(() => validateMcpConfigs(config("http://[::1]:3333/callback"))).toThrow();
  expect(() => validateMcpConfigs(config("http://localhost:3333/other"))).toThrow();
});
