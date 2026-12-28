import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  inspectZooRuntimeState,
  MAX_ZOO_SESSION_LOCATOR_LENGTH,
  MAX_ZOO_WORKSPACE_FINGERPRINT_LENGTH,
  ZOO_RUNTIME_INSPECTION_TOOL_NAME,
  ZooRuntimeInspectionInputError,
} from "./zoo_runtime_inspection.ts";

export { ZOO_RUNTIME_INSPECTION_TOOL_NAME };

export const zooRuntimeInspectionInputSchema = z.object({
  sessionLocator: z.string().max(MAX_ZOO_SESSION_LOCATOR_LENGTH).optional()
    .describe(
      "Narrow optional session locator (task ID; A-Z a-z 0-9 _ - only). Used solely to correlate against the recent Zoo task index; never used to address content.",
    ),
  workspaceFingerprint: z
    .string()
    .max(MAX_ZOO_WORKSPACE_FINGERPRINT_LENGTH)
    .optional()
    .describe(
      "Narrow optional workspace fingerprint (A-Z a-z 0-9 _ - only). Echoed for correlation context only; no approved concept maps it to workspace storage.",
    ),
}).strict();

export const zooRuntimeInspectionToolConfig = {
  description:
    "Read-only, idempotent, bounded introspection of approved Zoo Code and VS Code Server runtime-state metadata: recent VS Code Server log-root recency, Zoo settings-file existence and parseability without values, Zoo task index and per-task metadata, and current-session correlation. Closed-world: allowlisted metadata paths only, regular files only, no symlinks followed, traversal-proof, capped candidates and bytes. Returns metadata and classifications with reliability labels (current, stale, ambiguous, unavailable) and never reads or returns content from conversation histories, UI message logs, transcripts, message bodies, prompts, responses, tool arguments, terminal output, environment values, credentials, tokens, endpoint values, secret storage, databases, caches, VS Code History, or unrelated workspace storage. Never mutates or repairs state; unavailable state is reported, not an error.",
  inputSchema: zooRuntimeInspectionInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

export type ZooRuntimeInspectionToolInput = z.infer<
  typeof zooRuntimeInspectionInputSchema
>;

export async function invokeZooRuntimeInspectionTool(
  input: ZooRuntimeInspectionToolInput,
) {
  try {
    const result = await inspectZooRuntimeState(input);
    return {
      content: [{
        type: "text" as const,
        text: JSON.stringify(result, null, 2),
      }],
    };
  } catch (error) {
    const message = error instanceof ZooRuntimeInspectionInputError
      ? error.message
      : "Runtime-state inspection is unavailable.";
    return {
      content: [{
        type: "text" as const,
        text: `Validation error: ${message}`,
      }],
      isError: true,
    };
  }
}

export function registerZooRuntimeInspectionTool(
  server: McpServer,
): void {
  server.registerTool(
    ZOO_RUNTIME_INSPECTION_TOOL_NAME,
    zooRuntimeInspectionToolConfig,
    invokeZooRuntimeInspectionTool,
  );
}
