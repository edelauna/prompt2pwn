import { assertEquals, assertStringIncludes } from "@std/assert";
import { createApp } from "./server.ts";

Deno.test("stateless HTTP serves consecutive MCP requests", async () => {
  const app = createApp();
  const call = async (id: number, method: string, params: object) => {
    const response = await app.request("/mcp", {
      method: "POST",
      headers: {
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    assertEquals(response.status, 200);
    return await response.text();
  };
  assertStringIncludes(
    await call(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "http-test", version: "1" },
    }),
    '"protocolVersion"',
  );
  assertStringIncludes(
    await call(2, "tools/list", {}),
    "get_zoo_code_review_workflow",
  );
  assertStringIncludes(
    await call(3, "prompts/list", {}),
    "parallel_code_review",
  );
  assertStringIncludes(
    await call(4, "tools/call", {
      name: "get_zoo_code_review_workflow",
      arguments: {
        target: "https://github.com/Zoo-Code-Org/Zoo-Code/pull/1046",
      },
    }),
    "repos/Zoo-Code-Org/Zoo-Code/pulls/1046",
  );
  const [tools, prompts] = await Promise.all([
    call(5, "tools/list", {}),
    call(6, "prompts/list", {}),
  ]);
  assertStringIncludes(tools, "get_zoo_code_review_workflow");
  assertStringIncludes(prompts, "parallel_code_review");
});
