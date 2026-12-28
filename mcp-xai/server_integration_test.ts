import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertEquals, assertStringIncludes } from "@std/assert";
import { PARALLEL_CODE_REVIEW_TOOL_NAME } from "./parallel_code_review_tool.ts";
import {
  PENDING_REVIEW_STAGING_TOOL_NAME,
} from "./post_review_comments_prepare_tool.ts";
import { POST_REVIEW_COMMENTS_TOOL_NAME } from "./post_review_comments_tool.ts";
import {
  buildPostReviewCommentsWorkflow,
} from "./prompts/post_review_comments.ts";
import { buildZooParallelCodeReviewWorkflow } from "./prompts/parallel_code_review.ts";
import { buildZooCodeReviewWorkflow } from "./prompts/zoo_code_review.ts";
import { createMcpServer } from "./server.ts";
import { ZOO_CODE_REVIEW_TOOL_NAME } from "./zoo_code_review_tool.ts";
import {
  ZOO_RUNTIME_INSPECTION_TOOL_NAME,
} from "./zoo_runtime_inspection_tool.ts";

/**
 * Production-factory integration: prove the real `createMcpServer()`
 * registration path discovers and invokes the parallel-code-review workflow
 * tool (and keeps the legacy prompt registrations) WITHOUT triggering the
 * long-running top-level HTTP startup — server.ts only serves when run as the
 * main module, so importing it here never binds a port.
 */
Deno.test("production factory discovers, invokes, and errors the workflow tool over MCP", async () => {
  const server = createMcpServer();
  const client = new Client({ name: "integration-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport
    .createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    assertEquals(names.includes(PARALLEL_CODE_REVIEW_TOOL_NAME), true);
    assertEquals(names.includes("web_search"), true);
    assertEquals(names.includes("twitter_search"), true);
    assertEquals(names.includes("ctf_recon_search"), true);

    const workflowTool = listed.tools.find((tool) =>
      tool.name === PARALLEL_CODE_REVIEW_TOOL_NAME
    );
    assertEquals(workflowTool?.annotations?.readOnlyHint, true);
    assertEquals(workflowTool?.annotations?.destructiveHint, false);

    const prompts = await client.listPrompts();
    const promptNames = prompts.prompts.map((prompt) => prompt.name);
    assertEquals(promptNames.includes("parallel_code_review"), true);
    assertEquals(promptNames.includes("post_review_comments"), true);
    assertEquals(promptNames.includes("ctf_recon_guide"), true);

    const result = await client.callTool({
      name: PARALLEL_CODE_REVIEW_TOOL_NAME,
      arguments: {
        target: "https://github.com/example/project/pull/42/commits",
        focus: "documentation",
      },
    }, CallToolResultSchema);
    assertEquals(result.isError, undefined);
    const text = (result.content as Array<{ type: string; text?: string }>)[0];
    assertEquals(text.type, "text");
    assertEquals(
      text.text,
      buildZooParallelCodeReviewWorkflow({
        target: "https://github.com/example/project/pull/42/commits",
        focus: "documentation",
      }),
    );
    // The view tail was canonicalized to the base PR URL before rendering.
    assertStringIncludes(
      text.text ?? "",
      "- Target: `https://github.com/example/project/pull/42`",
    );

    const invalid = await client.callTool({
      name: PARALLEL_CODE_REVIEW_TOOL_NAME,
      arguments: { target: "main; echo pwned" },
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

/**
 * Coexistence contract: the lightweight `/zoo-code-review` workflow tool is
 * registered by the same production factory as the deep `/parallel-code-review`
 * tool and all pre-existing tools/prompts, without changing any of them.
 */
Deno.test("production factory registers the lightweight review tool alongside existing tools and prompts", async () => {
  const server = createMcpServer();
  const client = new Client({ name: "integration-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport
    .createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    assertEquals(names.includes(ZOO_CODE_REVIEW_TOOL_NAME), true);
    assertEquals(names.includes(PARALLEL_CODE_REVIEW_TOOL_NAME), true);
    assertEquals(names.includes(POST_REVIEW_COMMENTS_TOOL_NAME), true);
    assertEquals(names.includes(PENDING_REVIEW_STAGING_TOOL_NAME), true);
    assertEquals(names.includes(ZOO_RUNTIME_INSPECTION_TOOL_NAME), true);
    assertEquals(names.includes("web_search"), true);
    assertEquals(names.includes("twitter_search"), true);
    assertEquals(names.includes("ctf_recon_search"), true);

    // The runtime-state introspection helper is read-only and idempotent
    // through the production registration path, and the closed-world schema
    // rejects unknown keys outright.
    const inspectionTool = listed.tools.find((tool) =>
      tool.name === ZOO_RUNTIME_INSPECTION_TOOL_NAME
    );
    assertEquals(inspectionTool?.annotations?.readOnlyHint, true);
    assertEquals(inspectionTool?.annotations?.idempotentHint, true);
    assertEquals(inspectionTool?.annotations?.destructiveHint, false);
    assertEquals(inspectionTool?.annotations?.openWorldHint, false);
    const inspectionRejected = await client.callTool({
      name: ZOO_RUNTIME_INSPECTION_TOOL_NAME,
      arguments: { path: "/etc/passwd" },
    }, CallToolResultSchema);
    assertEquals(inspectionRejected.isError, true);
    const inspection = await client.callTool({
      name: ZOO_RUNTIME_INSPECTION_TOOL_NAME,
      arguments: {},
    }, CallToolResultSchema);
    assertEquals(inspection.isError, undefined);
    const inspectionText =
      (inspection.content as Array<{ type: string; text?: string }>)[0];
    assertEquals(inspectionText.type, "text");
    const inspectionJson = JSON.parse(inspectionText.text ?? "{}") as {
      concepts: Array<{ concept: string; reliability: string }>;
    };
    assertEquals(inspectionJson.concepts.length, 5);
    for (const concept of inspectionJson.concepts) {
      assertEquals(
        ["current", "stale", "ambiguous", "unavailable"].includes(
          concept.reliability,
        ),
        true,
        concept.concept,
      );
    }

    // The staging tool mutates only the server's ephemeral vault, so its
    // annotations are truthful: not read-only, not idempotent, and it
    // rejects contract-breaking payloads through the production factory.
    const stagingTool = listed.tools.find((tool) =>
      tool.name === PENDING_REVIEW_STAGING_TOOL_NAME
    );
    assertEquals(stagingTool?.annotations?.readOnlyHint, false);
    assertEquals(stagingTool?.annotations?.idempotentHint, false);
    assertEquals(stagingTool?.annotations?.destructiveHint, false);
    const stagingRejected = await client.callTool({
      name: PENDING_REVIEW_STAGING_TOOL_NAME,
      arguments: { event: "APPROVE" },
    }, CallToolResultSchema);
    assertEquals(stagingRejected.isError, true);

    const prompts = await client.listPrompts();
    const promptNames = prompts.prompts.map((prompt) => prompt.name);
    assertEquals(promptNames.includes("parallel_code_review"), true);
    assertEquals(promptNames.includes("post_review_comments"), true);
    assertEquals(promptNames.includes("ctf_recon_guide"), true);

    const result = await client.callTool({
      name: ZOO_CODE_REVIEW_TOOL_NAME,
      arguments: {
        target: "https://github.com/example/project/pull/7/commits",
        goal: "verify the quoted behavior",
      },
    }, CallToolResultSchema);
    assertEquals(result.isError, undefined);
    const text = (result.content as Array<{ type: string; text?: string }>)[0];
    assertEquals(
      text.text,
      buildZooCodeReviewWorkflow({
        target: "https://github.com/example/project/pull/7/commits",
        goal: "verify the quoted behavior",
      }),
    );
    // The view tail was canonicalized to the base PR URL before rendering.
    assertStringIncludes(
      text.text ?? "",
      "- Target: `https://github.com/example/project/pull/7`",
    );

    // The deep workflow tool still returns its own unchanged workflow.
    const deep = await client.callTool({
      name: PARALLEL_CODE_REVIEW_TOOL_NAME,
      arguments: { target: "main", focus: "documentation" },
    }, CallToolResultSchema);
    assertEquals(deep.isError, undefined);
    assertEquals(
      (deep.content as Array<{ text?: string }>)[0].text,
      buildZooParallelCodeReviewWorkflow({
        target: "main",
        focus: "documentation",
      }),
    );

    // The pending-review workflow tool is registered alongside the others and
    // keeps its PENDING-only contract intact through the production factory.
    const pending = await client.callTool({
      name: POST_REVIEW_COMMENTS_TOOL_NAME,
      arguments: {
        target: "https://github.com/example/project/pull/11/commits",
      },
    }, CallToolResultSchema);
    assertEquals(pending.isError, undefined);
    const pendingText = (pending.content as Array<{ text?: string }>)[0];
    assertEquals(
      pendingText.text,
      buildPostReviewCommentsWorkflow({
        target: "https://github.com/example/project/pull/11/commits",
      }),
    );
    assertStringIncludes(
      pendingText.text ?? "",
      "- Target: `https://github.com/example/project/pull/11`",
    );
    assertStringIncludes(pendingText.text ?? "", "never submitted");

    const invalid = await client.callTool({
      name: ZOO_CODE_REVIEW_TOOL_NAME,
      arguments: { target: "main; echo pwned" },
    }, CallToolResultSchema);
    assertEquals(invalid.isError, true);
    assertStringIncludes(
      (invalid.content as Array<{ text?: string }>)[0].text ?? "",
      "Validation error: Invalid target",
    );

    const pendingInvalid = await client.callTool({
      name: POST_REVIEW_COMMENTS_TOOL_NAME,
      arguments: { target: "main" },
    }, CallToolResultSchema);
    assertEquals(pendingInvalid.isError, true);
    assertStringIncludes(
      (pendingInvalid.content as Array<{ text?: string }>)[0].text ?? "",
      "Validation error: Invalid target",
    );

    // The closed-world schema rejects the persona focus key outright.
    const rejected = await client.callTool({
      name: ZOO_CODE_REVIEW_TOOL_NAME,
      arguments: { focus: "documentation" },
    }, CallToolResultSchema);
    assertEquals(rejected.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
