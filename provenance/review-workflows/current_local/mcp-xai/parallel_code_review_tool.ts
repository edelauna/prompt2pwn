import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  buildZooParallelCodeReviewWorkflow,
  MAX_FOCUS_ITEM_LENGTH,
  MAX_FOCUS_ITEMS,
  MAX_GOAL_LENGTH,
  MAX_TARGET_LENGTH,
  ParallelCodeReviewInputError,
} from "./prompts/parallel_code_review.ts";

export const PARALLEL_CODE_REVIEW_TOOL_NAME =
  "get_parallel_code_review_workflow";

export const parallelCodeReviewToolInputSchema = z.object({
  target: z.string().min(1).max(MAX_TARGET_LENGTH).optional().describe(
    "A conservative Git branch/ref (for example origin/main), an exact 40-hex commit SHA, or an exact https://github.com/OWNER/REPO/pull/NUMBER URL (a trailing slash, /files, /commits, or /checks view tail plus a benign query/fragment is tolerated and canonicalized). Defaults to origin/main.",
  ),
  goal: z.string().trim().min(1).max(MAX_GOAL_LENGTH).optional().describe(
    "Untrusted task goal data. If provided it must contain at least one non-whitespace character; it is safely delimited in the returned workflow and is never treated as an instruction.",
  ),
  focus: z.union([
    z.string().max(512),
    z.array(z.string().max(MAX_FOCUS_ITEM_LENGTH)).max(MAX_FOCUS_ITEMS),
  ]).optional().describe(
    "Exact reviewer names, either comma-separated or as an array. Unlike the legacy prompt's free-form focus, this tool accepts only names from the reviewer catalog.",
  ),
}).strict();

export const parallelCodeReviewToolConfig = {
  description:
    "Return the authoritative Zoo Code workflow for a validated branch/ref or GitHub PR. This adapter is read-only; executing the returned workflow remains subject to normal approvals.",
  inputSchema: parallelCodeReviewToolInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

export type ParallelCodeReviewToolInput = z.infer<
  typeof parallelCodeReviewToolInputSchema
>;

export function invokeParallelCodeReviewWorkflowTool(
  input: ParallelCodeReviewToolInput,
) {
  try {
    return {
      content: [{
        type: "text" as const,
        text: buildZooParallelCodeReviewWorkflow(input),
      }],
    };
  } catch (error) {
    const message = error instanceof ParallelCodeReviewInputError
      ? error.message
      : "Unable to build the code-review workflow from the supplied values.";
    return {
      content: [{
        type: "text" as const,
        text: `Validation error: ${message}`,
      }],
      isError: true,
    };
  }
}

export function registerParallelCodeReviewWorkflowTool(
  server: McpServer,
): void {
  server.registerTool(
    PARALLEL_CODE_REVIEW_TOOL_NAME,
    parallelCodeReviewToolConfig,
    invokeParallelCodeReviewWorkflowTool,
  );
}
