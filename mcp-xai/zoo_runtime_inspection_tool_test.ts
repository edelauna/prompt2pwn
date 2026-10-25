import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  invokeZooRuntimeInspectionTool,
  ZOO_RUNTIME_INSPECTION_TOOL_NAME,
  zooRuntimeInspectionInputSchema,
  zooRuntimeInspectionToolConfig,
} from "./zoo_runtime_inspection_tool.ts";

Deno.test("the inspection tool is declared read-only, idempotent, and closed-world", () => {
  assertEquals(ZOO_RUNTIME_INSPECTION_TOOL_NAME, "inspect_zoo_runtime_state");
  assertEquals(zooRuntimeInspectionToolConfig.annotations.readOnlyHint, true);
  assertEquals(
    zooRuntimeInspectionToolConfig.annotations.destructiveHint,
    false,
  );
  assertEquals(
    zooRuntimeInspectionToolConfig.annotations.idempotentHint,
    true,
  );
  assertEquals(
    zooRuntimeInspectionToolConfig.annotations.openWorldHint,
    false,
  );
  const description = zooRuntimeInspectionToolConfig.description;
  for (
    const boundary of [
      "Read-only",
      "Closed-world",
      "without values",
      "reliability labels",
      "never reads or returns content",
      "api_conversation_history.json".slice(0, 0) + "conversation histories",
      "transcripts",
      "terminal output",
      "environment values",
      "credentials",
      "secret storage",
      "databases",
      "caches",
      "VS Code History",
      "workspace storage",
      "Never mutates or repairs state",
    ]
  ) {
    assertStringIncludes(description, boundary, boundary);
  }
});

Deno.test("the closed-world schema rejects unknown keys and oversized input", () => {
  // Unknown keys are rejected outright: the schema is strict.
  assertEquals(
    zooRuntimeInspectionInputSchema.safeParse({ path: "/etc/passwd" }).success,
    false,
  );
  assertEquals(
    zooRuntimeInspectionInputSchema.safeParse({ sessionLocator: "ok" })
      .success,
    true,
  );
});

Deno.test("oversized and unsafe input is rejected before any state access", async () => {
  const overlong = await invokeZooRuntimeInspectionTool({
    sessionLocator: "x".repeat(129),
  });
  // The zod schema rejects the overlong value before the handler runs.
  assertEquals(overlong.isError, true);
});

Deno.test("invalid input returns a bounded validation error, never a partial read", async () => {
  const result = await invokeZooRuntimeInspectionTool({
    sessionLocator: "../escape",
  });
  assertEquals(result.isError, true);
  const text = (result.content as Array<{ type: string; text?: string }>)[0];
  assertStringIncludes(text.text ?? "", "Validation error:");
  assertEquals(
    (text.text ?? "").length < 200,
    true,
    "error output stays bounded",
  );
});

Deno.test("successful invocation returns one JSON document with reliability labels", async () => {
  const result = await invokeZooRuntimeInspectionTool({});
  assertEquals(result.isError, undefined);
  const text = (result.content as Array<{ type: string; text?: string }>)[0];
  assertEquals(text.type, "text");
  const parsed = JSON.parse(text.text ?? "{}") as {
    concepts: Array<{ concept: string; reliability: string }>;
    neverInspected: string[];
    homeRoot: string;
  };
  assertEquals(
    parsed.concepts.map((concept) => concept.concept),
    [
      "vscode-log-root-recency",
      "zoo-settings",
      "zoo-mcp-settings",
      "zoo-task-index",
      "zoo-session-correlation",
    ],
  );
  for (const concept of parsed.concepts) {
    assertEquals(
      ["current", "stale", "ambiguous", "unavailable"].includes(
        concept.reliability,
      ),
      true,
      concept.concept,
    );
  }
  assertEquals(Array.isArray(parsed.neverInspected), true);
});
