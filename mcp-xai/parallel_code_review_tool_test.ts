import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  buildZooParallelCodeReviewWorkflow,
  MAX_GOAL_LENGTH,
  MAX_TARGET_LENGTH,
} from "./prompts/parallel_code_review.ts";
import {
  invokeParallelCodeReviewWorkflowTool,
  PARALLEL_CODE_REVIEW_TOOL_NAME,
  parallelCodeReviewToolConfig,
  registerParallelCodeReviewWorkflowTool,
} from "./parallel_code_review_tool.ts";

Deno.test("workflow tool config declares a closed read-only contract", () => {
  assertEquals(
    PARALLEL_CODE_REVIEW_TOOL_NAME,
    "get_parallel_code_review_workflow",
  );
  assertEquals(parallelCodeReviewToolConfig.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  const parsed = parallelCodeReviewToolConfig.inputSchema.safeParse({
    target: "origin/main",
    goal: "review behavior",
    focus: ["security-privacy"],
  });
  assertEquals(parsed.success, true);
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({ unknown: true })
      .success,
    false,
  );
});

Deno.test("workflow tool schema mirrors the builder bounds", () => {
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({
      target: "a".repeat(MAX_TARGET_LENGTH),
    }).success,
    true,
  );
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({
      target: "a".repeat(MAX_TARGET_LENGTH + 1),
    }).success,
    false,
  );
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({
      goal: "a".repeat(MAX_GOAL_LENGTH + 1),
    }).success,
    false,
  );
  // Shared invariant at the Zoo tool boundary: a provided goal must contain
  // at least one non-whitespace character (`.trim().min(1)`-equivalent).
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({ goal: "" }).success,
    false,
  );
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({ goal: "   " })
      .success,
    false,
  );
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({ goal: "\t\n" })
      .success,
    false,
  );
  const trimmed = parallelCodeReviewToolConfig.inputSchema.safeParse({
    goal: "  review the login fix  ",
  });
  assertEquals(trimmed.success, true);
  assertEquals(
    trimmed.success ? trimmed.data.goal : undefined,
    "review the login fix",
  );
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({
      focus: Array.from({ length: 65 }, () => "documentation"),
    }).success,
    false,
  );
  assertEquals(
    parallelCodeReviewToolConfig.inputSchema.safeParse({
      focus: ["x".repeat(65)],
    }).success,
    false,
  );
});

Deno.test("workflow tool invocation matches the Zoo builder", () => {
  const input = {
    target: "https://github.com/example/project/pull/42",
    goal: "review behavior",
    focus: "correctness-contract,security-privacy",
  };
  const response = invokeParallelCodeReviewWorkflowTool(input);
  assertEquals(response.isError, undefined);
  assertEquals(
    response.content[0].text,
    buildZooParallelCodeReviewWorkflow(input),
  );

  const invalid = invokeParallelCodeReviewWorkflowTool({
    target: "main; echo x",
  });
  assertEquals(invalid.isError, true);
  assertStringIncludes(
    invalid.content[0].text,
    "Validation error: Invalid target",
  );
  assertEquals(invalid.content[0].text.includes("stack"), false);
});

Deno.test("workflow tool returns bounded errors and never generates huge workflows for oversized input", () => {
  const adversarialInputs: Array<Record<string, unknown>> = [
    { target: "a".repeat(100_000) },
    { target: `https://github.com/example/project/pull/${"9".repeat(100)}` },
    { goal: "x".repeat(1_000_000) },
    { focus: Array.from({ length: 10_000 }, () => "documentation") },
  ];
  for (const input of adversarialInputs) {
    const response = invokeParallelCodeReviewWorkflowTool(
      // Schema bounds are exercised separately; call the handler directly to
      // prove the builder enforces the bounds independently of zod.
      input as Parameters<typeof invokeParallelCodeReviewWorkflowTool>[0],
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
      text.includes("# Zoo Code sequential multi-review workflow"),
      false,
      "oversized input must not generate a workflow body",
    );
  }
});

Deno.test("workflow tool is discoverable and invokable over MCP in memory", async () => {
  const server = new McpServer({ name: "test-server", version: "1.0.0" });
  registerParallelCodeReviewWorkflowTool(server);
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
      item.name === PARALLEL_CODE_REVIEW_TOOL_NAME
    );
    assertEquals(tool?.annotations?.readOnlyHint, true);
    assertEquals(tool?.annotations?.destructiveHint, false);

    const result = await client.callTool({
      name: PARALLEL_CODE_REVIEW_TOOL_NAME,
      arguments: { target: "main", focus: "documentation" },
    }, CallToolResultSchema);
    assertEquals(result.isError, undefined);
    const content = result.content as Array<{
      type: string;
      text?: string;
    }>;
    const text = content[0];
    assertEquals(text.type, "text");
    if (text.type === "text") {
      assertEquals(
        text.text,
        buildZooParallelCodeReviewWorkflow({
          target: "main",
          focus: "documentation",
        }),
      );
    }

    const prResult = await client.callTool({
      name: PARALLEL_CODE_REVIEW_TOOL_NAME,
      arguments: { target: "https://github.com/example/project/pull/42/files" },
    }, CallToolResultSchema);
    assertEquals(prResult.isError, undefined);
    const prText = (prResult.content as Array<{ text?: string }>)[0];
    assertStringIncludes(
      prText.text ?? "",
      "- Target: `https://github.com/example/project/pull/42`",
    );

    const sha = "0123456789abcdef0123456789abcdef01234567";
    const shaResult = await client.callTool({
      name: PARALLEL_CODE_REVIEW_TOOL_NAME,
      arguments: { target: sha },
    }, CallToolResultSchema);
    assertEquals(shaResult.isError, undefined);
    const shaText = (shaResult.content as Array<{ text?: string }>)[0];
    assertStringIncludes(shaText.text ?? "", `- Target: \`${sha}\``);
  } finally {
    await client.close();
    await server.close();
  }
});
