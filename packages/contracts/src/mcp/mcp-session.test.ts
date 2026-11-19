import { describe, expect, it } from "vite-plus/test";
import { mcpSignInUrl, validateMcpSessionAction, validateMcpSessionResult } from "./mcp-session.js";

describe("MCP session contracts", () => {
  it("recognizes Pi's sign-in notice without classifying unrelated messages", () => {
    expect(
      mcpSignInUrl(
        'Sign in to MCP server "example" in your browser:\nhttps://example.test/authorize?code=x',
      ),
    ).toBe("https://example.test/authorize?code=x");
    expect(mcpSignInUrl("Signed in to MCP server.")).toBeUndefined();
  });

  it("accepts status and supported actions without ambiguous server names", () => {
    expect(validateMcpSessionAction({ sessionId: "s", action: "status" }).action).toBe("status");
    expect(
      validateMcpSessionAction({ sessionId: "s", action: "login", server: "example" }),
    ).toEqual({ sessionId: "s", action: "login", server: "example" });
    for (const invalid of [
      { sessionId: "", action: "status" },
      { sessionId: "s", action: "status", server: "example" },
      { sessionId: "s", action: "login", server: "two words" },
      { sessionId: "s", action: "delete" },
    ]) {
      expect(() => validateMcpSessionAction(invalid)).toThrow();
    }
  });

  it("accepts registered tool metadata and rejects incomplete results", () => {
    const result = {
      sessionId: "s",
      notices: [{ level: "info", message: "Ready" }],
      tools: [{ name: "ping", description: "Ping", exposure: "hidden", namespace: "fixture" }],
    };
    expect(validateMcpSessionResult(result)).toEqual(result);
    expect(() => validateMcpSessionResult({ ...result, tools: [{ name: "ping" }] })).toThrow();
    expect(() =>
      validateMcpSessionResult({ ...result, notices: [{ message: "Ready" }] }),
    ).toThrow();
  });
});
