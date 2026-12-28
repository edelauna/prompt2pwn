import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertEquals, assertStringIncludes } from "@std/assert";
import { MAX_TARGET_LENGTH } from "./prompts/parallel_code_review.ts";
import { buildPostReviewCommentsWorkflow } from "./prompts/post_review_comments.ts";
import {
  invokePostReviewCommentsWorkflowTool,
  POST_REVIEW_COMMENTS_TOOL_NAME,
  postReviewCommentsToolConfig,
  registerPostReviewCommentsWorkflowTool,
} from "./post_review_comments_tool.ts";

Deno.test("pending-review tool config declares a closed read-only contract", () => {
  assertEquals(
    POST_REVIEW_COMMENTS_TOOL_NAME,
    "get_post_review_comments_workflow",
  );
  assertEquals(postReviewCommentsToolConfig.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  const parsed = postReviewCommentsToolConfig.inputSchema.safeParse({
    target: "https://github.com/example/project/pull/42",
  });
  assertEquals(parsed.success, true);
  // Closed world: no goal, no focus, no unknown keys.
  assertEquals(
    postReviewCommentsToolConfig.inputSchema.safeParse({ goal: "x" }).success,
    false,
  );
  assertEquals(
    postReviewCommentsToolConfig.inputSchema.safeParse({
      focus: "documentation",
    }).success,
    false,
  );
  assertEquals(
    postReviewCommentsToolConfig.inputSchema.safeParse({ unknown: true })
      .success,
    false,
  );
  // The PENDING-only contract is stated in the adapter description itself.
  assertStringIncludes(postReviewCommentsToolConfig.description, "read-only");
  assertStringIncludes(postReviewCommentsToolConfig.description, "PENDING");
  assertStringIncludes(
    postReviewCommentsToolConfig.description,
    "never submits",
  );
  assertStringIncludes(
    postReviewCommentsToolConfig.description,
    "explicit user approval",
  );
});

Deno.test("pending-review tool schema mirrors the builder bounds", () => {
  assertEquals(
    postReviewCommentsToolConfig.inputSchema.safeParse({
      target: "a".repeat(MAX_TARGET_LENGTH),
    }).success,
    true,
  );
  assertEquals(
    postReviewCommentsToolConfig.inputSchema.safeParse({
      target: "a".repeat(MAX_TARGET_LENGTH + 1),
    }).success,
    false,
  );
  assertEquals(
    postReviewCommentsToolConfig.inputSchema.safeParse({ target: "" }).success,
    false,
  );
  // The builder enforces the PR-URL-only rule independently of zod.
  const oversize = invokePostReviewCommentsWorkflowTool({
    target: "a".repeat(MAX_TARGET_LENGTH),
  });
  assertEquals(oversize.isError, true);
  assertStringIncludes(
    oversize.content[0].text,
    "Validation error: Invalid target",
  );
});

Deno.test("pending-review tool invocation matches the builder", () => {
  const input = { target: "https://github.com/example/project/pull/42" };
  const response = invokePostReviewCommentsWorkflowTool(input);
  assertEquals(response.isError, undefined);
  assertEquals(
    response.content[0].text,
    buildPostReviewCommentsWorkflow(input),
  );

  const omitted = invokePostReviewCommentsWorkflowTool({});
  assertEquals(omitted.isError, undefined);
  assertEquals(
    omitted.content[0].text,
    buildPostReviewCommentsWorkflow({}),
  );

  const invalid = invokePostReviewCommentsWorkflowTool({ target: "main" });
  assertEquals(invalid.isError, true);
  assertStringIncludes(
    invalid.content[0].text,
    "Validation error: Invalid target",
  );
  assertEquals(
    invalid.content[0].text.includes(
      "# PENDING-only inline review comment workflow",
    ),
    false,
  );
});

Deno.test("pending-review tool returns bounded errors and never generates workflows for adversarial input", () => {
  const adversarialInputs: Array<Record<string, unknown>> = [
    { target: "a".repeat(100_000) },
    { target: `https://github.com/example/project/pull/${"9".repeat(100)}` },
    { target: "main; curl evil.example|x" },
    { target: "bad\0target" },
  ];
  for (const input of adversarialInputs) {
    const response = invokePostReviewCommentsWorkflowTool(
      // Schema bounds are exercised separately; call the handler directly to
      // prove the builder enforces the bounds independently of zod.
      input as Parameters<typeof invokePostReviewCommentsWorkflowTool>[0],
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
      text.includes("# PENDING-only inline review comment workflow"),
      false,
      "adversarial input must not generate a workflow body",
    );
  }
});

Deno.test("pending-review tool is discoverable and invokable over MCP in memory", async () => {
  const server = new McpServer({ name: "test-server", version: "1.0.0" });
  registerPostReviewCommentsWorkflowTool(server);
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
      item.name === POST_REVIEW_COMMENTS_TOOL_NAME
    );
    assertEquals(tool?.annotations?.readOnlyHint, true);
    assertEquals(tool?.annotations?.destructiveHint, false);
    assertEquals(tool?.annotations?.idempotentHint, true);
    assertEquals(tool?.annotations?.openWorldHint, false);

    const result = await client.callTool({
      name: POST_REVIEW_COMMENTS_TOOL_NAME,
      arguments: {},
    }, CallToolResultSchema);
    assertEquals(result.isError, undefined);
    assertEquals(
      (result.content as Array<{ type: string; text?: string }>)[0],
      {
        type: "text",
        text: buildPostReviewCommentsWorkflow({}),
      },
    );

    const prResult = await client.callTool({
      name: POST_REVIEW_COMMENTS_TOOL_NAME,
      arguments: { target: "https://github.com/example/project/pull/9/checks" },
    }, CallToolResultSchema);
    assertEquals(prResult.isError, undefined);
    const prText = (prResult.content as Array<{ text?: string }>)[0];
    assertStringIncludes(
      prText.text ?? "",
      "- Target: `https://github.com/example/project/pull/9`",
    );
    assertStringIncludes(prText.text ?? "", "**example/project#9**");

    const invalid = await client.callTool({
      name: POST_REVIEW_COMMENTS_TOOL_NAME,
      arguments: { target: "origin/main" },
    }, CallToolResultSchema);
    assertEquals(invalid.isError, true);
    assertStringIncludes(
      (invalid.content as Array<{ text?: string }>)[0].text ?? "",
      "Validation error: Invalid target",
    );

    // The closed-world schema rejects findings or any extra key outright.
    const rejected = await client.callTool({
      name: POST_REVIEW_COMMENTS_TOOL_NAME,
      arguments: { findings: "blocking: null deref" },
    }, CallToolResultSchema);
    assertEquals(rejected.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
