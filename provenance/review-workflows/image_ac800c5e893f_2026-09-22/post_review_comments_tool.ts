import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_TARGET_LENGTH } from "./prompts/parallel_code_review.ts";
import {
  buildPostReviewCommentsWorkflow,
  PostReviewCommentsInputError,
} from "./prompts/post_review_comments.ts";

export const POST_REVIEW_COMMENTS_TOOL_NAME =
  "get_post_review_comments_workflow";

export const postReviewCommentsToolInputSchema = z.object({
  target: z.string().min(1).max(MAX_TARGET_LENGTH).optional().describe(
    "An exact public https://github.com/OWNER/REPO/pull/NUMBER URL. Omit to resolve the pull request from the completed review earlier in the same conversation.",
  ),
}).strict();

export const postReviewCommentsToolConfig = {
  description:
    "Return the PENDING-only workflow for posting confirmed review findings as GitHub inline review comments: verifies the PR and exact head, reconfirms every finding against the current diff, stops on an existing pending review by the authenticated user, and creates a PENDING review only after explicit user approval. It never submits, approves, or publishes a review. This adapter is read-only; executing the returned workflow remains subject to normal approvals.",
  inputSchema: postReviewCommentsToolInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

export type PostReviewCommentsToolInput = z.infer<
  typeof postReviewCommentsToolInputSchema
>;

export function invokePostReviewCommentsWorkflowTool(
  input: PostReviewCommentsToolInput,
) {
  try {
    return {
      content: [{
        type: "text" as const,
        text: buildPostReviewCommentsWorkflow(input),
      }],
    };
  } catch (error) {
    const message = error instanceof PostReviewCommentsInputError
      ? error.message
      : "Unable to build the pending-review workflow from the supplied values.";
    return {
      content: [{
        type: "text" as const,
        text: `Validation error: ${message}`,
      }],
      isError: true,
    };
  }
}

export function registerPostReviewCommentsWorkflowTool(
  server: McpServer,
): void {
  server.registerTool(
    POST_REVIEW_COMMENTS_TOOL_NAME,
    postReviewCommentsToolConfig,
    invokePostReviewCommentsWorkflowTool,
  );
}
