import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import {
  consumePendingReviewPayload,
  PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH,
  PENDING_REVIEW_PAYLOAD_MAX_ENTRIES,
  PENDING_REVIEW_PAYLOAD_MAX_REQUEST_BODY_CHARS,
  PENDING_REVIEW_PAYLOAD_TTL_MS,
  stagedPendingReviewPayloadCount,
  stagePendingReviewPayload,
} from "./post_review_comments_payload_store.ts";
import {
  invokePreparePostReviewCommentsTool,
  PENDING_REVIEW_STAGING_TOOL_NAME,
  preparePostReviewCommentsToolConfig,
  registerPreparePostReviewCommentsTool,
} from "./post_review_comments_prepare_tool.ts";
import { createApp } from "./server.ts";

const COMMIT = "a".repeat(39) + "b";

function validInput(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    owner: "example",
    repo: "project",
    pr: 42,
    commit_id: COMMIT,
    comments: [
      {
        path: "src/app.ts",
        line: 10,
        side: "RIGHT",
        body: "Could this early return hide the null case?",
      },
    ],
    ...overrides,
  };
}

Deno.test("staging store validates, bounds, and consumes payloads single-use", () => {
  assertEquals(stagedPendingReviewPayloadCount(), 0);
  const staged = stagePendingReviewPayload(validInput());
  assertEquals(staged.token.length, 64);
  assertEquals(/^[0-9a-f]{64}$/.test(staged.token), true);
  assertEquals(staged.owner, "example");
  assertEquals(staged.repo, "project");
  assertEquals(staged.pr, 42);
  assertEquals(staged.commit_id, COMMIT);
  assertEquals(staged.commentCount, 1);
  assertEquals(staged.commentLocations, ["src/app.ts:10"]);
  assertEquals(staged.expiresInSeconds, PENDING_REVIEW_PAYLOAD_TTL_MS / 1000);
  assertEquals(stagedPendingReviewPayloadCount(), 1);

  const document = consumePendingReviewPayload(staged.token);
  assertFalse(document === undefined, "the first consume must succeed");
  assertEquals(document!.commit_id, COMMIT);
  assertEquals(stagedPendingReviewPayloadCount(), 0);
  assertEquals(
    consumePendingReviewPayload(staged.token),
    undefined,
    "the token must be single-use",
  );

  assertEquals(consumePendingReviewPayload("garbage"), undefined);
  assertEquals(consumePendingReviewPayload(42), undefined);
});

Deno.test("staged payloads expire after their TTL", async () => {
  const staged = stagePendingReviewPayload(validInput(), 1);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assertEquals(
    consumePendingReviewPayload(staged.token),
    undefined,
    "an expired token must not be consumable",
  );
  // The next stage sweeps the expired entry away.
  assertEquals(stagedPendingReviewPayloadCount(), 0);
  const fresh = stagePendingReviewPayload(validInput());
  assertEquals(stagedPendingReviewPayloadCount(), 1);
  consumePendingReviewPayload(fresh.token);
});

Deno.test("staging store rejects invalid documents with bounded errors", () => {
  for (
    const [label, value] of [
      ["event", validInput({ event: "APPROVE" })],
      ["top-level body", validInput({ body: "summary" })],
      [
        "left side",
        validInput({
          comments: [{ path: "a.ts", line: 1, side: "LEFT", body: "x" }],
        }),
      ],
      ["bad head", validInput({ commit_id: "HEAD" })],
      ["empty comments", validInput({ comments: [] })],
    ] as const
  ) {
    let message = "";
    try {
      stagePendingReviewPayload(value);
    } catch (error) {
      message = (error as Error).message;
    }
    assertStringIncludes(message, "invalid input");
    assertEquals(
      stagedPendingReviewPayloadCount(),
      0,
      `${label}: rejected documents must not be staged`,
    );
  }
});

Deno.test("staged payloads round-trip adversarial comment bodies byte-exact and never echo bodies in the summary", () => {
  const adversarialBody =
    'quotes " and \\ backslashes\nnewlines\ttabs \u0000 control $(rm -rf /) `id` EOF';
  const staged = stagePendingReviewPayload(validInput({
    comments: [{ path: "a.ts", line: 3, side: "RIGHT", body: adversarialBody }],
  }));
  assertFalse(
    JSON.stringify(staged).includes("rm -rf"),
    "the summary must not carry comment bodies",
  );
  const document = consumePendingReviewPayload(staged.token)!;
  const payload = JSON.stringify({
    commit_id: document.commit_id,
    comments: document.comments.map((comment) => ({
      path: comment.path,
      line: comment.line,
      side: comment.side,
      ...(comment.start_line === undefined
        ? {}
        : { start_line: comment.start_line }),
      body: comment.body,
    })),
  });
  assertEquals(JSON.parse(payload).comments[0].body, adversarialBody);
});

Deno.test("staging store enforces its entry bound", () => {
  const tokens: string[] = [];
  try {
    let threw = false;
    while (
      stagedPendingReviewPayloadCount() <= PENDING_REVIEW_PAYLOAD_MAX_ENTRIES
    ) {
      try {
        tokens.push(stagePendingReviewPayload(validInput()).token);
      } catch {
        threw = true;
        break;
      }
    }
    assertEquals(threw, true, "the store must refuse entries beyond the bound");
    assertStringIncludes(
      (() => {
        try {
          stagePendingReviewPayload(validInput());
          return "";
        } catch (error) {
          return (error as Error).message;
        }
      })(),
      "staging store is full",
    );
  } finally {
    for (const token of tokens) consumePendingReviewPayload(token);
  }
});

Deno.test("staging tool config declares a bounded, non-idempotent, non-read-only contract", () => {
  assertEquals(
    PENDING_REVIEW_STAGING_TOOL_NAME,
    "prepare_post_review_comments_payload",
  );
  assertEquals(preparePostReviewCommentsToolConfig.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  });
  const parsed = preparePostReviewCommentsToolConfig.inputSchema.safeParse(
    validInput(),
  );
  assertEquals(parsed.success, true);
  // Closed world: no event field, no top-level body, no unknown keys.
  for (
    const rejected of [
      validInput({ event: "COMMENT" }),
      validInput({ body: "summary" }),
      { goal: "x" },
    ]
  ) {
    assertEquals(
      preparePostReviewCommentsToolConfig.inputSchema.safeParse(rejected)
        .success,
      false,
    );
  }
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "never contacts GitHub",
  );
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "performs no GitHub mutation",
  );
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "single-use opaque token",
  );
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "The token is the only authorization for retrieval (bearer)",
  );
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "no secrecy is enforced for it",
  );
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "model-visible",
  );
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "not read-only and not idempotent",
  );
  assertStringIncludes(
    preparePostReviewCommentsToolConfig.description,
    "only after the user explicitly approved",
  );
});

Deno.test("staging tool invocation stages valid input and returns bounded errors for invalid input", () => {
  const response = invokePreparePostReviewCommentsTool(
    validInput() as never,
  );
  assertEquals(response.isError, undefined);
  assertStringIncludes(
    response.content[0].text,
    "Staged pending-review payload",
  );
  assertStringIncludes(response.content[0].text, "**example/project#42**");
  assertStringIncludes(response.content[0].text, COMMIT);
  assertStringIncludes(response.content[0].text, "Comment count: 1");
  assertStringIncludes(
    response.content[0].text,
    PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH,
  );
  assertStringIncludes(
    response.content[0].text,
    "Token exposure: the token is model-visible",
  );
  assertFalse(
    response.content[0].text.includes("keep it out of logs"),
    "the inaccurate secrecy claim must be gone",
  );
  assertFalse(
    response.content[0].text.includes("over loopback"),
    "the endpoint is on the published server; no loopback claim",
  );
  assertEquals(
    response.content[0].text.includes("Could this early return"),
    false,
    "comment bodies must not be echoed back",
  );

  const invalid = invokePreparePostReviewCommentsTool(
    validInput({ event: "COMMENT" }) as never,
  );
  assertEquals(invalid.isError, true);
  assertStringIncludes(invalid.content[0].text, "Staging error:");
  assertEquals(invalid.content[0].text.length < 500, true);
});

Deno.test("staging tool is discoverable and invokable over MCP in memory", async () => {
  const server = new McpServer({ name: "test-server", version: "1.0.0" });
  registerPreparePostReviewCommentsTool(server);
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
      item.name === PENDING_REVIEW_STAGING_TOOL_NAME
    );
    assertFalse(tool === undefined, "staging tool must be registered");
    assertEquals(tool?.annotations?.readOnlyHint, false);
    assertEquals(tool?.annotations?.destructiveHint, false);
    assertEquals(tool?.annotations?.idempotentHint, false);

    const result = await client.callTool({
      name: PENDING_REVIEW_STAGING_TOOL_NAME,
      arguments: validInput(),
    }, CallToolResultSchema);
    assertEquals(result.isError, undefined);
    const text = (result.content as Array<{ text?: string }>)[0].text ?? "";
    assertStringIncludes(text, "Staged pending-review payload");

    const rejected = await client.callTool({
      name: PENDING_REVIEW_STAGING_TOOL_NAME,
      arguments: validInput({ event: "APPROVE" }),
    }, CallToolResultSchema);
    assertEquals(rejected.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});

function endpointRequest(token: unknown): Request {
  return new Request(
    `http://127.0.0.1:1337${PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    },
  );
}

function genericRequest(path: string, init?: RequestInit): Request {
  return new Request(`http://127.0.0.1:1337${path}`, init);
}

Deno.test("published payload route consumes staged payloads single-use and fails closed", async () => {
  const app = createApp();

  const badJson = await app.fetch(
    genericRequest(PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH, {
      method: "POST",
      body: "not json",
    }),
  );
  assertEquals(badJson.status, 400);

  const noToken = await app.fetch(
    genericRequest(PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  );
  assertEquals(noToken.status, 400);

  const unknown = await app.fetch(endpointRequest("f".repeat(64)));
  assertEquals(unknown.status, 404);
  const unknownText = await unknown.text();
  assertEquals(
    unknownText.includes("example"),
    false,
    "the 404 must not echo staged content",
  );
  assertEquals(unknownText.includes(COMMIT), false);

  const staged = stagePendingReviewPayload(validInput());
  const first = await app.fetch(endpointRequest(staged.token));
  assertEquals(first.status, 200);
  const body = await first.json() as {
    document: { commit_id: string; comments: unknown[] };
  };
  assertEquals(body.document.commit_id, COMMIT);
  assertEquals(body.document.comments.length, 1);

  const second = await app.fetch(endpointRequest(staged.token));
  assertEquals(second.status, 404, "the token must be single-use");
});

Deno.test("published payload route enforces shape, size, and method limits with generic errors", async () => {
  const app = createApp();

  // Wrong methods are refused; the route answers nothing but POST.
  for (const method of ["GET", "PUT", "DELETE"]) {
    const wrongMethod = await app.fetch(
      genericRequest(PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH, { method }),
    );
    assertEquals(wrongMethod.status, 405, method);
  }

  // Oversized bodies are refused before parsing.
  const oversized = "x".repeat(
    PENDING_REVIEW_PAYLOAD_MAX_REQUEST_BODY_CHARS + 1,
  );
  const tooBig = await app.fetch(
    genericRequest(PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH, {
      method: "POST",
      body: oversized,
    }),
  );
  assertEquals(tooBig.status, 413);

  const bigJson = await app.fetch(
    genericRequest(PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: "f".repeat(64),
        padding: "y".repeat(PENDING_REVIEW_PAYLOAD_MAX_REQUEST_BODY_CHARS),
      }),
    }),
  );
  assertEquals(bigJson.status, 413);

  // Malformed shapes are generic bad requests.
  for (
    const shape of [
      JSON.stringify({ token: "short" }),
      JSON.stringify({ token: "F".repeat(64) }),
      JSON.stringify({ token: "f".repeat(64), extra: true }),
      JSON.stringify({ token: 42 }),
      JSON.stringify([]),
      `${JSON.stringify({ token: "f".repeat(64) })} trailing`,
    ]
  ) {
    const bad = await app.fetch(
      genericRequest(PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH, {
        method: "POST",
        body: shape,
      }),
    );
    assertEquals(bad.status, 400, shape);
  }
});

Deno.test("the published route path is exact and matches the helper constant", async () => {
  const app = createApp();
  const staged = stagePendingReviewPayload(validInput());
  try {
    // A path one character off must not consume the token.
    const wrongPath = await app.fetch(
      genericRequest(`${PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH}-x`, {
        method: "POST",
        body: JSON.stringify({ token: staged.token }),
      }),
    );
    assertEquals(wrongPath.status, 404);
    const stillThere = await app.fetch(endpointRequest(staged.token));
    assertEquals(stillThere.status, 200);
    await stillThere.body?.cancel();
  } finally {
    consumePendingReviewPayload(staged.token);
  }
});
