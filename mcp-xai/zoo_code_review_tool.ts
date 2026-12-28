import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MAX_GOAL_LENGTH,
  MAX_TARGET_LENGTH,
} from "./prompts/parallel_code_review.ts";
import {
  buildZooCodeReviewWorkflow,
  ZooCodeReviewInputError,
} from "./prompts/zoo_code_review.ts";

export const ZOO_CODE_REVIEW_TOOL_NAME = "get_zoo_code_review_workflow";

export const zooCodeReviewToolInputSchema = z.object({
  target: z.string().min(1).max(MAX_TARGET_LENGTH).optional().describe(
    "A conservative Git branch/ref (for example origin/main), an exact 40-hex commit SHA, or an exact https://github.com/OWNER/REPO/pull/NUMBER URL (a trailing slash, /files, /commits, or /checks view tail plus a benign query/fragment is tolerated and canonicalized). Defaults to origin/main.",
  ),
  goal: z.string().trim().min(1).max(MAX_GOAL_LENGTH).optional().describe(
    "Untrusted task goal data. If provided it must contain at least one non-whitespace character; it is safely delimited in the returned workflow and is never treated as an instruction.",
  ),
}).strict();

export const zooCodeReviewToolConfig = {
  description:
    "Return the lightweight Zoo Code review workflow for a validated branch/ref, exact commit SHA, or GitHub PR: one parent-agent semantic review of the exact local snapshot with no subagents, inspection and synthesis of exact-head CI evidence (warnings, mutation artifacts, lifecycle/model-check classifications, never only the green conclusion), at most one read-only inspect_zoo_runtime_state helper call when persistence boundaries are in scope, and at most one targeted validation. CI-complementary by design; this adapter is read-only, and executing the returned workflow remains subject to normal approvals.",
  inputSchema: zooCodeReviewToolInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

export type ZooCodeReviewToolInput = z.infer<
  typeof zooCodeReviewToolInputSchema
>;

export function invokeZooCodeReviewWorkflowTool(
  input: ZooCodeReviewToolInput,
) {
  try {
    return {
      content: [{
        type: "text" as const,
        text: buildZooCodeReviewWorkflow(input),
      }],
    };
  } catch (error) {
    const message = error instanceof ZooCodeReviewInputError
      ? error.message
      : "Unable to build the lightweight review workflow from the supplied values.";
    return {
      content: [{
        type: "text" as const,
        text: `Validation error: ${message}`,
      }],
      isError: true,
    };
  }
}

export function registerZooCodeReviewWorkflowTool(
  server: McpServer,
): void {
  server.registerTool(
    ZOO_CODE_REVIEW_TOOL_NAME,
    zooCodeReviewToolConfig,
    invokeZooCodeReviewWorkflowTool,
  );
}
