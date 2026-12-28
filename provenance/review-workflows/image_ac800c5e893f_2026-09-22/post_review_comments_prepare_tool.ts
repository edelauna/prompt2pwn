import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MAX_COMMENT_BODY_CHARS,
  MAX_COMMENT_PATH_CHARS,
  MAX_COMMENTS,
  MAX_LINE,
  PendingReviewMutationError,
} from "./post_pending_review_mutation.ts";
import {
  PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH,
  type StagedPendingReviewPayloadSummary,
  stagePendingReviewPayload,
} from "./post_review_comments_payload_store.ts";
import { PENDING_REVIEW_STAGING_TOOL_NAME } from "./prompts/post_review_comments.ts";

export { PENDING_REVIEW_STAGING_TOOL_NAME };

const commentSchema = z.object({
  path: z.string().min(1).max(MAX_COMMENT_PATH_CHARS).describe(
    "File path relative to the repository root. No absolute paths and no . or .. segments.",
  ),
  line: z.number().int().min(1).max(MAX_LINE).describe(
    "RIGHT-side line number at the verified head. For a range, the last line.",
  ),
  side: z.literal("RIGHT").describe(
    "Always RIGHT: the new version of the file.",
  ),
  start_line: z.number().int().min(1).max(MAX_LINE).optional().describe(
    "First line, only for a multi-line range. Must be less than line.",
  ),
  body: z.string().min(1).max(MAX_COMMENT_BODY_CHARS).describe(
    "The comment text as a human reviewer would write it.",
  ),
}).strict();

export const preparePostReviewCommentsToolInputSchema = z.object({
  owner: z.string().min(1).max(39).describe(
    "Repository owner from the verified PR.",
  ),
  repo: z.string().min(1).max(100).describe(
    "Repository name from the verified PR.",
  ),
  pr: z.number().int().min(1).max(2_147_483_647).describe(
    "Pull request number.",
  ),
  commit_id: z.string().length(40).describe(
    "The exact 40-hex headRefOid recorded in the verification step.",
  ),
  comments: z.array(commentSchema).min(1).max(MAX_COMMENTS).describe(
    "One object per drafted comment. Send no event field and no top-level body.",
  ),
}).strict();

export const preparePostReviewCommentsToolConfig = {
  description:
    "Stage strictly validated pending-review comment payloads for the installed pending-review mutation helper. Accepts structured comment objects, validates them, stores them server-side for a short TTL, and returns a single-use opaque token the helper exchanges at this server's pending-review payload endpoint. The token is the only authorization for retrieval (bearer): anyone who holds a live token can consume it once, and it carries no GitHub authority. The token is model-visible, it travels in the helper command line, and it can enter transcripts, process listings, command logs, or shell history; no secrecy is enforced for it. This tool never contacts GitHub, performs no GitHub mutation, and mutates only this server's ephemeral staging state, so it is not read-only and not idempotent. Call it only after the user explicitly approved the exact PR, head, and comment list; a token must not exist before that approval.",
  inputSchema: preparePostReviewCommentsToolInputSchema,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
} as const;

export type PreparePostReviewCommentsToolInput = z.infer<
  typeof preparePostReviewCommentsToolInputSchema
>;

function summaryText(staged: StagedPendingReviewPayloadSummary): string {
  const locations = staged.commentLocations.map((location) => `- ${location}`)
    .join("\n");
  return [
    "Staged pending-review payload. Before running the helper, compare every line against the recorded user approval and stop on any mismatch:",
    `- Token: \`${staged.token}\` (single-use, expires in ${staged.expiresInSeconds}s; it is the only retrieval authorization, do not reuse it)`,
    `- Token exposure: the token is model-visible, travels in the helper command line, and can enter transcripts, process listings, command logs, or shell history. It grants one-time read and consumption of the staged payload and carries no GitHub authority.`,
    `- Target: **${staged.owner}/${staged.repo}#${staged.pr}**`,
    `- Commit: \`${staged.commit_id}\``,
    `- Comment count: ${staged.commentCount}`,
    `- Helper endpoint path: \`${PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH}\` on this MCP server (the helper appends it to the server origin)`,
    "Comment locations:",
    locations,
    "No comment body is echoed back. The staged payload carries no credentials and grants no GitHub authority; the helper consumes it exactly once through a fixed POST to the endpoint path above.",
  ].join("\n");
}

export function invokePreparePostReviewCommentsTool(
  input: PreparePostReviewCommentsToolInput,
) {
  try {
    const staged = stagePendingReviewPayload(input);
    return {
      content: [{
        type: "text" as const,
        text: summaryText(staged),
      }],
    };
  } catch (error) {
    const message = error instanceof PendingReviewMutationError
      ? error.message
      : "Unable to stage the pending-review payload.";
    return {
      content: [{
        type: "text" as const,
        text: `Staging error: ${message}`,
      }],
      isError: true,
    };
  }
}

export function registerPreparePostReviewCommentsTool(
  server: McpServer,
): void {
  server.registerTool(
    PENDING_REVIEW_STAGING_TOOL_NAME,
    preparePostReviewCommentsToolConfig,
    invokePreparePostReviewCommentsTool,
  );
}
