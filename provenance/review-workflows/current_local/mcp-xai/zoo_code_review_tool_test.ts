import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  MAX_GOAL_LENGTH,
  MAX_TARGET_LENGTH,
} from "./prompts/parallel_code_review.ts";
import { buildZooCodeReviewWorkflow } from "./prompts/zoo_code_review.ts";
import {
  invokeZooCodeReviewWorkflowTool,
  registerZooCodeReviewWorkflowTool,
  ZOO_CODE_REVIEW_TOOL_NAME,
  zooCodeReviewToolConfig,
} from "./zoo_code_review_tool.ts";

Deno.test("lightweight review tool config declares a closed read-only contract", () => {
  assertEquals(ZOO_CODE_REVIEW_TOOL_NAME, "get_zoo_code_review_workflow");
  assertEquals(zooCodeReviewToolConfig.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  const parsed = zooCodeReviewToolConfig.inputSchema.safeParse({
    target: "origin/main",
    goal: "review behavior",
  });
  assertEquals(parsed.success, true);
  // Closed world: no persona focus, no unknown keys.
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({ focus: "documentation" })
      .success,
    false,
  );
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({ unknown: true }).success,
    false,
  );
  // The CI-complementary purpose and read-only adapter contract are stated.
  assertStringIncludes(zooCodeReviewToolConfig.description, "CI-complementary");
  assertStringIncludes(zooCodeReviewToolConfig.description, "read-only");
  assertStringIncludes(zooCodeReviewToolConfig.description, "no subagents");
});

Deno.test("lightweight review tool schema mirrors the builder bounds", () => {
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({
      target: "a".repeat(MAX_TARGET_LENGTH),
    }).success,
    true,
  );
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({
      target: "a".repeat(MAX_TARGET_LENGTH + 1),
    }).success,
    false,
  );
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({
      goal: "a".repeat(MAX_GOAL_LENGTH),
    }).success,
    true,
  );
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({
      goal: "a".repeat(MAX_GOAL_LENGTH + 1),
    }).success,
    false,
  );
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({ target: "" }).success,
    false,
  );
  // Shared invariant at the Zoo tool boundary: a provided goal must contain
  // at least one non-whitespace character (`.trim().min(1)`-equivalent).
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({ goal: "" }).success,
    false,
  );
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({ goal: "   " }).success,
    false,
  );
  assertEquals(
    zooCodeReviewToolConfig.inputSchema.safeParse({ goal: "\t\n" }).success,
    false,
  );
  const trimmed = zooCodeReviewToolConfig.inputSchema.safeParse({
    goal: "  review behavior  ",
  });
  assertEquals(trimmed.success, true);
  assertEquals(
    trimmed.success ? trimmed.data.goal : undefined,
    "review behavior",
  );
});

Deno.test("lightweight review tool invocation matches the builder", () => {
  const input = {
    target: "https://github.com/example/project/pull/42",
    goal: "review behavior",
  };
  const response = invokeZooCodeReviewWorkflowTool(input);
  assertEquals(response.isError, undefined);
  assertEquals(
    response.content[0].text,
    buildZooCodeReviewWorkflow(input),
  );

  const invalid = invokeZooCodeReviewWorkflowTool({
    target: "main; echo x",
  });
  assertEquals(invalid.isError, true);
  assertStringIncludes(
    invalid.content[0].text,
    "Validation error: Invalid target",
  );
  assertEquals(
    invalid.content[0].text.includes(
      "# Zoo Code lightweight single-parent review workflow",
    ),
    false,
  );
});

Deno.test("lightweight review tool returns bounded errors and never generates workflows for oversized input", () => {
  const adversarialInputs: Array<Record<string, unknown>> = [
    { target: "a".repeat(100_000) },
    { target: `https://github.com/example/project/pull/${"9".repeat(100)}` },
    { goal: "x".repeat(1_000_000) },
    { goal: "bad\0goal" },
  ];
  for (const input of adversarialInputs) {
    const response = invokeZooCodeReviewWorkflowTool(
      // Schema bounds are exercised separately; call the handler directly to
      // prove the builder enforces the bounds independently of zod.
      input as Parameters<typeof invokeZooCodeReviewWorkflowTool>[0],
    );
    assertEquals(response.isError, true);
    const text = response.content[0].text;
    assertStringIncludes(text, "Validation error:");
    assertEquals(
      text.length < 500,
      true,
      `error response is not bounded (${text.length} chars)`,
    );
    assertEquals(
      text.includes("# Zoo Code lightweight single-parent review workflow"),
      false,
      "oversized input must not generate a workflow body",
    );
  }
});

Deno.test("lightweight review tool is discoverable and invokable over MCP in memory", async () => {
  const server = new McpServer({ name: "test-server", version: "1.0.0" });
  registerZooCodeReviewWorkflowTool(server);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport
    .createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const listed = await client.listTools();
    const tool = listed.tools.find((item) =>
      item.name === ZOO_CODE_REVIEW_TOOL_NAME
    );
    assertEquals(tool?.annotations?.readOnlyHint, true);
    assertEquals(tool?.annotations?.destructiveHint, false);
    assertEquals(tool?.annotations?.idempotentHint, true);
    assertEquals(tool?.annotations?.openWorldHint, false);

    const result = await client.callTool({
      name: ZOO_CODE_REVIEW_TOOL_NAME,
      arguments: {},
    }, CallToolResultSchema);
    assertEquals(result.isError, undefined);
    assertEquals(
      (result.content as Array<{ type: string; text?: string }>)[0],
      {
        type: "text",
        text: buildZooCodeReviewWorkflow({}),
      },
    );

    const prResult = await client.callTool({
      name: ZOO_CODE_REVIEW_TOOL_NAME,
      arguments: { target: "https://github.com/example/project/pull/9/checks" },
    }, CallToolResultSchema);
    assertEquals(prResult.isError, undefined);
    const prText = (prResult.content as Array<{ text?: string }>)[0];
    assertStringIncludes(
      prText.text ?? "",
      "- Target: `https://github.com/example/project/pull/9`",
    );
    assertStringIncludes(prText.text ?? "", "**example/project#9**");

    const sha = "fedcba9876543210fedcba9876543210fedcba98";
    const shaResult = await client.callTool({
      name: ZOO_CODE_REVIEW_TOOL_NAME,
      arguments: { target: sha },
    }, CallToolResultSchema);
    assertEquals(shaResult.isError, undefined);
    const shaText = (shaResult.content as Array<{ text?: string }>)[0];
    assertStringIncludes(shaText.text ?? "", `- Target: \`${sha}\``);

    const invalid = await client.callTool({
      name: ZOO_CODE_REVIEW_TOOL_NAME,
      arguments: { target: "feature..branch" },
    }, CallToolResultSchema);
    assertEquals(invalid.isError, true);
    assertStringIncludes(
      (invalid.content as Array<{ text?: string }>)[0].text ?? "",
      "Validation error: Invalid target",
    );
  } finally {
    await client.close();
    await server.close();
  }
});
